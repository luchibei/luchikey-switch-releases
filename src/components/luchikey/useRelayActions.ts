import { useCallback, useContext, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import {
  QueryClientContext,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type { ExternalToast } from "sonner";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { providersApi, type AppId } from "@/lib/api";
import { desktopAppApi } from "@/lib/api/desktopApp";
import { proxyApi } from "@/lib/api/proxy";
import {
  relayAccountApi,
  type RelayAccountStatus,
} from "@/lib/api/relayAccount";
import { usageApi, type GatewaySettings } from "@/lib/api/relayUsage";
import { notifySwitchWarnings } from "@/hooks/useProviderActions";
import { proxyKeys } from "@/lib/query/proxy";
import { CLAUDE_DESKTOP_STATUS_QUERY_KEY } from "@/lib/query/queries";
import { providerUsageKeys } from "@/lib/query/usage";
import { toast } from "@/lib/toast";
import { reportFrontendError } from "@/lib/frontendLogger";
import { appHas } from "@/config/appSpecs";
import { EDITION, type RelayAppId } from "@/config/edition";
import type { CodexWebSocketUpgrade } from "@/types/proxy";
import {
  applyRelayKey,
  checkRelayKey,
  formatAppList,
  formatRelayKeyCheckError,
  resolveEffectiveRelayBaseUrl,
  setCodexRelayImageEnabled,
  switchRelayMode,
  type RelayAppResult,
} from "@/lib/luchikey/relay";
import {
  codexImageGenerationInfo,
  relayBaseUrlFor,
} from "@/lib/luchikey/keyTools";
import { codexHistorySplitToastExtras } from "@/utils/codexHistorySplitHint";
import {
  requestDesktopAppRestart,
  showDesktopRestartableToast,
} from "@/utils/desktopRestartToast";
import {
  formatLocalSwitchError,
  translateLocalSwitchError,
} from "@/utils/errorUtils";
import { routeSwitchNotification } from "@/utils/routeSwitchNotification";
import { relayQueryKeys } from "./account/queries";

const CODEX_OFFICIAL_HINT_KEY = "luchikey:codexOfficialHintShown";
const CODEX_HINT_TOAST_MS = 15000;

/**
 * 第一次把 Codex 切到官方时提示一次：在中转站上聊过的会话，官方解不开其中的加密推理内容，
 * 在官方继续可能报错（见 luchikey/README.md「跨中转站和官方续聊」）。
 */
export function showCodexOfficialHintOnce(t: (key: string) => string) {
  try {
    if (localStorage.getItem(CODEX_OFFICIAL_HINT_KEY) === "1") return;
    localStorage.setItem(CODEX_OFFICIAL_HINT_KEY, "1");
  } catch {
    // 存不了就每次都提示，不影响切换
  }
  toast.info(t("luchikey.switch.codexOfficialHint"), {
    duration: CODEX_HINT_TOAST_MS,
    closeButton: true,
  });
}

/** 把后端 SwitchResult 返回的 warnings / route / codexHistorySplit 提示出来（与工具页行为对齐） */
export function notifySwitchResultExtras(
  results: readonly RelayAppResult[],
  t: TFunction,
) {
  for (const result of results) {
    if (!result.ok) continue;
    notifySwitchWarnings(result.warnings, t);
    if (result.route) {
      toast.info(
        routeSwitchNotification(
          result.route,
          result.appId,
          result.providerName ?? EDITION.relayName,
          t,
        ),
        { duration: 6000 },
      );
    }
    if (result.codexHistorySplit) {
      toast.info(APP_DISPLAY_NAME[result.appId], {
        ...codexHistorySplitToastExtras(result.codexHistorySplit, t),
      });
    }
  }
}

export type RefreshToolsTarget =
  | RelayAppId
  | { appId: RelayAppId; providerId?: string };

/** 切换或保存多个带桌面端的应用时：先发主提示，再探测哪些桌面端已安装并给出独立可重启按钮。 */
export function showMultiDesktopRestartableToast({
  apps,
  message,
  t,
  options,
  queryClient,
}: {
  apps: readonly AppId[];
  message: string;
  t: TFunction;
  options?: ExternalToast;
  queryClient?: QueryClient;
}): string | number {
  const uniqueApps = [...new Set(apps.filter((a) => appHas(a, "desktopApp")))];
  const id = toast.success(message, options);
  if (uniqueApps.length === 0 || options?.action) {
    return id;
  }
  if (uniqueApps.length === 1) {
    return showDesktopRestartableToast({
      app: uniqueApps[0],
      message,
      t,
      options: { ...options, id },
      queryClient,
    });
  }
  void Promise.all(
    uniqueApps.map(async (app) => {
      try {
        const status = await desktopAppApi.getStatus(app, false);
        return status.supported && status.installed ? { app, status } : null;
      } catch {
        return null;
      }
    }),
  ).then((entries) => {
    const installed = entries.filter(
      (entry): entry is NonNullable<(typeof entries)[number]> => entry !== null,
    );
    if (installed.length === 0) return;
    const duration = Math.max(options?.duration ?? 0, 8000);
    const [first, ...rest] = installed;
    const firstDisplayName =
      first.status.displayName || APP_DISPLAY_NAME[first.app];
    toast.success(message, {
      ...options,
      ...(id !== undefined ? { id } : {}),
      duration,
      closeButton: options?.closeButton ?? true,
      action: {
        label:
          rest.length > 0
            ? `${t("appPage.desktopApp.restartApp")} ${firstDisplayName}`
            : t("appPage.desktopApp.restartApp"),
        onClick: () => {
          void (async () => {
            let latestRunning = first.status.running;
            let latestDisplayName = firstDisplayName;
            try {
              const latest = await desktopAppApi.getStatus(first.app, false);
              if (!latest.supported || !latest.installed) return;
              latestRunning = latest.running;
              latestDisplayName = latest.displayName || latestDisplayName;
            } catch {
              // Fall back to initial status if live probe fails.
            }
            requestDesktopAppRestart({
              app: first.app,
              displayName: latestDisplayName,
              running: latestRunning,
              t,
              queryClient,
            });
          })();
        },
      },
    });
    for (const extra of rest) {
      const displayName =
        extra.status.displayName || APP_DISPLAY_NAME[extra.app];
      showDesktopRestartableToast({
        app: extra.app,
        message: t("luchikey.switch.restartAppPrompt", {
          name: displayName,
          defaultValue: `${displayName} 重启后生效`,
        }),
        t,
        options: { duration, closeButton: true },
        queryClient,
      });
    }
  });
  return id;
}

/** 改了工具配置之后：刷新这些工具的供应商列表、用量脚本缓存、Claude 托管认证状态和托盘菜单。 */
export function useRefreshTools() {
  const queryClient = useContext(QueryClientContext);
  return useCallback(
    async (targets: readonly RefreshToolsTarget[]) => {
      const normalized = targets.map((item) =>
        typeof item === "string" ? { appId: item } : item,
      );
      const uniqueApps = [...new Set(normalized.map((item) => item.appId))];
      if (queryClient) {
        await Promise.all([
          ...uniqueApps.map((app) =>
            queryClient.invalidateQueries({ queryKey: ["providers", app] }),
          ),
          ...normalized.flatMap((item) =>
            item.providerId
              ? [
                  queryClient.invalidateQueries({
                    queryKey: providerUsageKeys.script(
                      item.providerId,
                      item.appId,
                    ),
                  }),
                ]
              : [],
          ),
          ...(uniqueApps.includes("claude-desktop")
            ? [
                queryClient.invalidateQueries({
                  queryKey: CLAUDE_DESKTOP_STATUS_QUERY_KEY,
                }),
              ]
            : []),
          ...(uniqueApps.includes("claude")
            ? [
                queryClient.invalidateQueries({
                  queryKey: ["managed-auth-status", "claude_official"],
                }),
              ]
            : []),
          ...(uniqueApps.includes("codex")
            ? [
                queryClient.invalidateQueries({
                  queryKey: proxyKeys.codexWebSocket,
                }),
              ]
            : []),
          queryClient.invalidateQueries({ queryKey: ["settings"] }),
        ]);
      }
      try {
        await providersApi.updateTrayMenu();
      } catch (error) {
        reportFrontendError("[luchikey] Failed to update tray menu", error);
      }
    },
    [queryClient],
  );
}

/** 把一个工具切到中转站或官方账号，并提示结果。 */
export function useRelaySwitch() {
  const { t } = useTranslation();
  const queryClient = useContext(QueryClientContext);
  const refresh = useRefreshTools();
  return useCallback(
    async (
      appId: RelayAppId,
      target: "relay" | "official",
    ): Promise<RelayAppResult> => {
      const result = await switchRelayMode(appId, target);
      await refresh([appId]);
      const apps = APP_DISPLAY_NAME[appId];
      if (!result.ok) {
        if (result.error === "relay_not_configured") {
          toast.info(t("luchikey.switch.noRelay"));
        } else {
          const localizedError = result.error
            ? translateLocalSwitchError(result.error, t) || result.error
            : t("common.unknown");
          toast.error(
            t("luchikey.switch.failed", {
              app: apps,
              error: localizedError,
            }),
            { duration: 8000, closeButton: true },
          );
        }
      } else if (result.unchanged) {
        toast.info(
          target === "relay"
            ? t("luchikey.switch.alreadyRelay", { apps })
            : t("luchikey.switch.alreadyOfficial", { apps }),
        );
      } else {
        showDesktopRestartableToast({
          app: appId,
          message:
            target === "relay"
              ? t("luchikey.switch.toRelay", { apps })
              : t("luchikey.switch.toOfficial", { apps }),
          t,
          options: {
            description: t("luchikey.switch.restartHint"),
            duration: 6000,
          },
          queryClient: queryClient ?? undefined,
        });
        notifySwitchResultExtras([result], t);
        if (appId === "codex" && target === "official") {
          showCodexOfficialHintOnce(t);
        }
      }
      return result;
    },
    [queryClient, refresh, t],
  );
}

export interface AccountKeyContext {
  baseUrl?: string;
  codexAllowImageGeneration?: boolean;
  codexImageFallbackVia?: boolean;
  codexImageFallbackGroupName?: string;
  codexImageFallbackPrice?: number | null;
}

/**
 * 粘贴进来的 Key 如果就是当前账号里的某一把，按它的分组给出请求地址与 Codex 生图能力；
 * 没登录、或不是当前账号的 Key，返回空对象（保留卡片原设置）。
 */
export function useAccountKeyContext() {
  const queryClient = useQueryClient();
  return useCallback(
    async (apiKey: string): Promise<AccountKeyContext> => {
      const status = queryClient.getQueryData<RelayAccountStatus>(
        relayQueryKeys.status,
      );
      if (!status?.signedIn) return {};
      try {
        const [keys, groups, publicSettings] = await Promise.all([
          queryClient.fetchQuery({
            queryKey: relayQueryKeys.keys,
            queryFn: () => relayAccountApi.keys(),
            staleTime: 30_000,
          }),
          queryClient.fetchQuery({
            queryKey: relayQueryKeys.groups,
            queryFn: () => relayAccountApi.groups(),
            staleTime: 10 * 60_000,
          }),
          typeof usageApi.publicSettings === "function"
            ? queryClient
                .fetchQuery({
                  queryKey: relayQueryKeys.publicSettings,
                  queryFn: () => usageApi.publicSettings(),
                  staleTime: 10 * 60_000,
                })
                .catch(() =>
                  queryClient.getQueryData<GatewaySettings>(
                    relayQueryKeys.publicSettings,
                  ),
                )
            : Promise.resolve(
                queryClient.getQueryData<GatewaySettings>(
                  relayQueryKeys.publicSettings,
                ),
              ),
        ]);
        const match = keys.find((key) => key.key === apiKey.trim());
        if (!match) return {};
        const imageInfo = codexImageGenerationInfo(
          match,
          groups,
          publicSettings
            ? {
                enabled: publicSettings.codexImageFallbackEnabled,
                groupName: publicSettings.codexImageFallbackGroupName,
                price: publicSettings.codexImageFallbackPrice,
              }
            : undefined,
        );
        return {
          baseUrl: relayBaseUrlFor(match, groups, status.effectiveOrigin),
          codexAllowImageGeneration: imageInfo.allowed,
          codexImageFallbackVia: imageInfo.viaFallback,
          codexImageFallbackGroupName: imageInfo.fallbackGroupName,
          codexImageFallbackPrice: imageInfo.fallbackPrice,
        };
      } catch (error) {
        reportFrontendError(
          "[luchikey] Could not look the key up in the account",
          error,
        );
        return {};
      }
    },
    [queryClient],
  );
}

export interface ToggleCodexImageOptions {
  /** 当前不是中转站模式时，提示“将在切回中转站并重启 Codex 后生效” */
  inactive?: boolean;
  onNotConfigured?: () => void;
}

/** 一键开启或关闭 Codex 中转站原生生图扩展并刷新工具列表与托盘菜单。 */
export function useToggleCodexImageGeneration() {
  const { t } = useTranslation();
  const queryClient = useContext(QueryClientContext);
  const refresh = useRefreshTools();
  return useCallback(
    async (
      enabled: boolean,
      options?: ToggleCodexImageOptions,
    ): Promise<RelayAppResult> => {
      const result = await setCodexRelayImageEnabled(enabled);
      await refresh(["codex"]);
      if (!result.ok) {
        if (result.error === "relay_not_configured") {
          toast.info(t("luchikey.switch.noRelay"));
          options?.onNotConfigured?.();
        } else if (result.error === "unsupported_config_format") {
          toast.error(
            t("luchikey.tools.codexImageUnsupportedFormat", {
              defaultValue:
                "当前 Codex config.toml 格式暂不支持自动切换，请手动编辑配置。",
            }),
            { duration: 8000, closeButton: true },
          );
        } else {
          const localizedError = result.error
            ? translateLocalSwitchError(result.error, t) || result.error
            : t("common.unknown");
          toast.error(
            t("luchikey.tools.codexImageToggleFailed", {
              error: localizedError,
            }),
            { duration: 8000, closeButton: true },
          );
        }
      } else if (result.unchanged) {
        toast.info(
          enabled
            ? t("luchikey.tools.codexImageAlreadyOn")
            : t("luchikey.tools.codexImageAlreadyOff"),
        );
      } else {
        const message = enabled
          ? t("luchikey.tools.codexImageEnabledToast")
          : t("luchikey.tools.codexImageDisabledToast");
        if (options?.inactive) {
          toast.success(message, {
            description: t("luchikey.tools.codexImageInactiveRestartHint", {
              defaultValue: "将在切回中转站并完全重启 Codex 后生效。",
            }),
            duration: 6000,
            closeButton: true,
          });
        } else {
          showDesktopRestartableToast({
            app: "codex",
            message,
            t,
            options: {
              description: t("luchikey.tools.codexImageRestartHint"),
              duration: 6000,
              closeButton: true,
            },
            queryClient: queryClient ?? undefined,
          });
        }
      }
      return result;
    },
    [queryClient, refresh, t],
  );
}

/** 把直连中转站、还在走 HTTP 的 Codex 升级到 WebSocket，并提示结果。 */
export function useUpgradeCodexWebSocket() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [upgrading, setUpgrading] = useState(false);
  const busyRef = useRef(false);

  /** 返回这次的结果；正在试连或出错时返回 undefined。 */
  const upgrade = useCallback(async (): Promise<
    CodexWebSocketUpgrade["status"] | undefined
  > => {
    if (busyRef.current) return undefined;
    busyRef.current = true;
    setUpgrading(true);
    try {
      const result = await proxyApi.upgradeCodexWebSocket();
      if (result.status === "upgraded") {
        showDesktopRestartableToast({
          app: "codex",
          message: t("luchikey.tools.codexWsUpgraded"),
          t,
          options: {
            description: t("luchikey.tools.codexImageRestartHint"),
            duration: 8000,
            closeButton: true,
          },
          queryClient,
        });
      } else if (result.status === "kept") {
        toast.warning(t("luchikey.tools.codexWsKept"), {
          description: result.reason,
          duration: 10000,
          closeButton: true,
        });
      } else {
        toast.info(t("luchikey.tools.codexWsUnneeded"));
      }
      return result.status;
    } catch (error) {
      toast.error(
        t("luchikey.tools.codexWsFailed", {
          error: formatLocalSwitchError(error, t) || t("common.unknown"),
        }),
        { duration: 10000, closeButton: true },
      );
      return undefined;
    } finally {
      await queryClient.invalidateQueries({
        queryKey: proxyKeys.codexWebSocket,
      });
      busyRef.current = false;
      setUpgrading(false);
    }
  }, [queryClient, t]);

  return { upgrading, upgrade };
}

export interface ApplyAccountKeyOptions {
  apiKey: string;
  apps: readonly RelayAppId[];
  /** Claude Code、Gemini CLI 的请求地址（Antigravity 分组的 Key 走 `/antigravity`） */
  baseUrl: string;
  /** Codex 是否允许原生生图扩展 */
  codexAllowImageGeneration?: boolean;
}

/**
 * 把账号里的一把 Key 用于选中的工具：先用这把 Key 查一次模型列表（选 Codex、Gemini 的模型），
 * 再写配置并切到中转站。逐个工具提示结果，返回每个工具的结果。
 */
export function useApplyRelayKey() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const refresh = useRefreshTools();
  return useCallback(
    async ({
      apiKey,
      apps,
      baseUrl,
      codexAllowImageGeneration,
    }: ApplyAccountKeyOptions): Promise<RelayAppResult[]> => {
      if (apps.length === 0) return [];
      const accountOrigin = queryClient.getQueryData<RelayAccountStatus>(
        relayQueryKeys.status,
      )?.effectiveOrigin;
      const check = await checkRelayKey(apiKey, accountOrigin);
      if (check.status === "invalid") {
        toast.error(t("luchikey.setup.invalidKey"));
        return apps.map((appId) => ({ appId, ok: false, error: "invalid" }));
      }
      if (check.status === "rejected") {
        toast.error(formatRelayKeyCheckError(t, check));
        return apps.map((appId) => ({
          appId,
          ok: false,
          error: check.message,
        }));
      }
      const effectiveOrigin =
        check.status === "ok"
          ? (check.relayOrigin ?? accountOrigin)
          : accountOrigin;
      const results = await applyRelayKey({
        apiKey,
        apps,
        activate: true,
        models: check.status === "ok" ? check.models : undefined,
        catalog: check.status === "ok" ? check.catalog : undefined,
        baseUrl: resolveEffectiveRelayBaseUrl(baseUrl, effectiveOrigin),
        relayOrigin: effectiveOrigin,
        codexAllowImageGeneration,
      });
      await refresh(
        results.map((result) => ({
          appId: result.appId,
          providerId: result.providerId,
        })),
      );

      for (const result of results.filter((item) => !item.ok)) {
        const rawError = result.needsRouting
          ? t("luchikey.setup.desktopNeedsRouting", {
              defaultValue:
                "Claude Desktop 当前卡片包含非 Claude 模型路由映射。请先在 Claude Desktop 开启「本地路由模式」，再应用此 Key。",
            })
          : result.error
            ? translateLocalSwitchError(result.error, t) || result.error
            : t("common.unknown");
        const errorText = result.savedBeforeSwitchError
          ? t("luchikey.setup.savedPartialSwitchFailed", {
              error: rawError,
              defaultValue: "配置已保存，但切换失败：{{error}}",
            })
          : rawError;
        toast.error(
          t("luchikey.setup.failed", {
            app: APP_DISPLAY_NAME[result.appId],
            error: errorText,
          }),
          { duration: 8000, closeButton: true },
        );
      }
      const succeeded = results.filter((item) => item.ok);
      if (succeeded.length > 0) {
        const message = t("luchikey.setup.switched", {
          apps: formatAppList(
            succeeded.map((item) => APP_DISPLAY_NAME[item.appId]),
            i18n.language,
          ),
        });
        const restartableApps = succeeded
          .map((item) => item.appId)
          .filter((a) => appHas(a, "desktopApp"));
        if (restartableApps.length === 1) {
          showDesktopRestartableToast({
            app: restartableApps[0],
            message,
            t,
            options: {
              description: t("luchikey.switch.restartHint"),
              duration: 6000,
              closeButton: true,
            },
            queryClient,
          });
        } else if (restartableApps.length > 1) {
          showMultiDesktopRestartableToast({
            apps: restartableApps,
            message,
            t,
            options: {
              description: t("luchikey.switch.restartHint"),
              duration: 6000,
              closeButton: true,
            },
            queryClient,
          });
        } else {
          toast.success(message, {
            description: t("luchikey.switch.restartHint"),
            duration: 6000,
            closeButton: true,
          });
        }
        notifySwitchResultExtras(succeeded, t);
        if (check.status === "error") {
          // 三个域名都没连上：Key 没核对过，模型也只能写默认的，不能只报「已切换」
          toast.warning(t("luchikey.relayFlows.uncheckedKey"), {
            duration: 12000,
            closeButton: true,
          });
        }
      }
      return results;
    },
    [queryClient, refresh, t, i18n.language],
  );
}
