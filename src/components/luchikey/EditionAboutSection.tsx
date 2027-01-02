import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  CircleHelp,
  Compass,
  Download,
  FileText,
  Github,
  Globe,
  Info,
  KeyRound,
  Loader2,
  LogOut,
  RefreshCw,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { UpdateInstallConfirmDialog } from "@/components/UpdateInstallConfirmDialog";
import { AnnualReportEntryButton } from "@/components/usage/annual-report/AnnualReportEntryButton";
import { SettingsRow } from "@/components/settings/SettingsLayout";

const AnnualReportModal = lazy(() =>
  import("@/components/usage/annual-report/AnnualReportModal").then((m) => ({
    default: m.AnnualReportModal,
  })),
);
import { providersApi, settingsApi } from "@/lib/api";
import { EDITION, mapEditionUrlForHost } from "@/config/edition";
import {
  useOptionalUpdate,
  useUpdateActiveConnections,
  useUpdateDownloadProgress,
} from "@/contexts/UpdateContext";
import { cn } from "@/lib/utils";
import {
  formatDownloadProgress,
  isUacCancelledError,
  needsAppRestartRecovery,
  stripUacCancelledPrefix,
} from "@/lib/updater";
import luchikeyLogo from "@/assets/icons/luchikey-logo.png";
import { toast } from "@/lib/toast";
import { clearRelayConsoleLogin } from "@/lib/luchikey/console";
import { reportFrontendError } from "@/lib/frontendLogger";
import { extractErrorMessage } from "@/utils/errorUtils";
import { useOptionalRelayAccount } from "./account/RelayAccountProvider";
import { useGatewaySettings } from "./account/queries";
import { openDesktopGuide } from "./guide";
import { AgreementDocumentsDialog } from "./login/AgreementDocumentsDialog";
import { NetworkSelfCheckPanel } from "./NetworkSelfCheckPanel";
import { useOpenRelayConsole } from "./useOpenRelayConsole";

interface EditionAboutSectionProps {
  isPortable: boolean;
  autoUpdateEnabled?: boolean;
  usageEnabled?: boolean;
  onAutoSave?: (updates: { autoUpdateEnabled: boolean }) => Promise<boolean>;
}

// 版本号本地读取、不走网络；缓存一份只是为了重新进入页面时不闪一下加载态
let appVersionCache: string | null = null;

function sanitizeDisplayError(error: unknown): string {
  const raw = extractErrorMessage(error) || String(error ?? "");
  if (!raw) return "";
  return raw
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "sk-[REDACTED]")
    .replace(
      /([?&](?:token|key|api_key|apikey|secret|password|access_token)=)[^&\s]+/gi,
      "$1[REDACTED]",
    )
    .replace(/[A-Za-z]:\\(?:[^\\\s"':]+\\)+[^\\\s"']*/g, "[path]")
    .replace(/\\\\[^\s"']+/g, "[path]")
    .replace(
      /\/(?:Users|home|var|tmp|opt|etc|Applications)\/[^\s"':]+/g,
      "[path]",
    )
    .split(/\r?\n/)[0]
    .slice(0, 200);
}

/** 仅接受公开设置中合法的 https:// 文档链接，其它协议或格式回退内置默认地址。 */
export function safeDocUrl(raw?: string | null): string {
  const trimmed = raw?.trim();
  if (!trimmed) return EDITION.docsUrl;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.toString() : EDITION.docsUrl;
  } catch {
    return EDITION.docsUrl;
  }
}

/** 将后端 `self_install_block_reason()` 原因码映射为可直接行动的提示文案。 */
export function formatSelfInstallBlockReason(
  reason: string | null | undefined,
  t: TFunction,
  isMacOs: boolean,
  isLinux: boolean,
): string {
  switch (reason) {
    case "mounted_dmg_volume":
      return t("luchikey.relayFlows.manualUpdateHintMacDmg", {
        defaultValue:
          "当前正直接从只读 DMG 镜像运行，无法应用内自更新。请先将应用拖入「应用程序」目录后重新打开，或点击上方按钮前往下载页手动升级。",
      });
    case "app_translocation":
      return t("luchikey.relayFlows.manualUpdateHintMacTranslocation", {
        defaultValue:
          "当前应用运行在 macOS 安全隔离目录（App Translocation），无法应用内自更新。请将应用移入「应用程序」目录后重新打开，或使用下载页的一键命令升级。",
      });
    case "path_contains_single_quote":
      return t("luchikey.relayFlows.manualUpdateHintMacQuote", {
        defaultValue:
          "当前应用路径包含单引号（'），macOS 无法执行应用内替换。请移至 /Applications 后重试，或点击上方按钮前往下载页手动升级。",
      });
    case "bundle_parent_not_writable":
    case "bundle_not_writable":
      return t("luchikey.relayFlows.manualUpdateHintMacReadonly", {
        defaultValue:
          "当前用户对应用所在目录无写入权限，无法应用内自更新。请移入 ~/Applications 或调整目录权限后重试，或点击上方按钮前往下载页手动升级。",
      });
    case "linux_non_appimage":
      return t("settings.manualUpdateHintLinux");
    default:
      if (isMacOs) {
        return t("luchikey.relayFlows.manualUpdateHintMac", {
          defaultValue:
            "当前 macOS 运行位置（如只读 DMG、App Translocation 或无写入权限目录）不支持应用内自动更新，请将应用移入「应用程序」目录后重试，或点击上方按钮前往下载页手动升级。",
        });
      }
      if (isLinux) {
        return t("settings.manualUpdateHintLinux");
      }
      return t("luchikey.relayFlows.manualUpdateHintGeneric", {
        defaultValue:
          "当前安装方式不支持应用内自动更新，请点击上方按钮前往下载页手动升级。",
      });
  }
}

/**
 * 设置 → 关于（LuchiKey 版）：版本、应用内更新 / 自动下载开关、手动获取入口、中转站常用链接与开源致谢。
 *
 * 始终取代上游 AboutSection：不显示上游 CC Switch Logo、Star 引导或上游 GitHub Releases 链接，
 * 所有应用内更新请求指向 LuchiKey 自建静态分发源并校验证书签名。
 */
export function EditionAboutSection({
  isPortable,
  autoUpdateEnabled = false,
  usageEnabled = true,
  onAutoSave,
}: EditionAboutSectionProps) {
  const { t } = useTranslation();
  const [version, setVersion] = useState<string | null>(appVersionCache);
  const [annualReportOpen, setAnnualReportOpen] = useState(false);

  useEffect(() => {
    if (!usageEnabled && annualReportOpen) {
      setAnnualReportOpen(false);
    }
  }, [annualReportOpen, usageEnabled]);
  const [localDownloading, setLocalDownloading] = useState(false);
  const [clearingConsole, setClearingConsole] = useState(false);
  const clearingConsoleRef = useRef(false);
  const [savingAutoUpdate, setSavingAutoUpdate] = useState(false);
  const autoUpdateSavingRef = useRef(false);
  const [notesExpanded, setNotesExpanded] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [installUacCancelled, setInstallUacCancelled] = useState(false);
  const [installNeedsRecovery, setInstallNeedsRecovery] = useState(false);
  const [confirmInstallOpen, setConfirmInstallOpen] = useState(false);
  const [waitingForActive, setWaitingForActive] = useState(false);
  const publicSettings = useGatewaySettings(true);
  const relayAccount = useOptionalRelayAccount();
  const relayOrigin =
    (
      relayAccount?.status as
        | { effectiveOrigin?: string; host?: string }
        | undefined
    )?.effectiveOrigin ?? relayAccount?.status?.host;
  const isFallbackCn = Boolean(
    relayOrigin && /\.luchikey\.cn(?:[:/]|$)/i.test(relayOrigin),
  );
  const docsUrl = mapEditionUrlForHost(
    safeDocUrl(publicSettings.data?.docUrl),
    relayOrigin,
  );
  const downloadUrl = mapEditionUrlForHost(EDITION.downloadUrl, relayOrigin);
  const isLinux =
    typeof navigator !== "undefined" &&
    /linux/i.test(navigator.userAgent || navigator.platform || "");
  const isMacOs =
    typeof navigator !== "undefined" &&
    /(mac|darwin)/i.test(navigator.userAgent || navigator.platform || "");
  const signedIn = Boolean(relayAccount?.signedIn);
  const updateCtx = useOptionalUpdate();
  const selfUpdateActive = EDITION.selfUpdateEnabled && Boolean(updateCtx);

  const hasUpdate = updateCtx?.hasUpdate ?? false;
  const updateInfo = updateCtx?.updateInfo ?? null;
  const isChecking = updateCtx?.isChecking ?? false;
  const updateError = updateCtx?.error ?? null;
  const autoUpdateSupported = updateCtx?.autoUpdateSupported ?? false;
  const selfInstallBlockReason = updateCtx?.selfInstallBlockReason ?? null;
  const routingInUse = updateCtx?.routingInUse ?? false;
  const activeConnections = useUpdateActiveConnections();
  const autoUpdateDownloading = updateCtx?.autoUpdateDownloading ?? false;
  const isInstalling = updateCtx?.isInstalling ?? localDownloading;
  const setIsInstalling = updateCtx?.setIsInstalling ?? setLocalDownloading;
  const isDownloading = isInstalling;
  const readyUpdate = updateCtx?.readyUpdate ?? null;
  const contextProgress = useUpdateDownloadProgress();
  const downloadProgress =
    contextProgress ?? updateCtx?.downloadProgress ?? null;
  const checkUpdate = updateCtx?.checkUpdate;
  const resetDismiss = updateCtx?.resetDismiss;
  const clearUpdate = updateCtx?.clearUpdate;
  const clearDownloadProgress = updateCtx?.clearDownloadProgress;
  const refreshAutoUpdate = updateCtx?.refreshAutoUpdate;
  const startAutoDownload = updateCtx?.startAutoDownload;
  const progressText = formatDownloadProgress(downloadProgress);

  useEffect(() => {
    let active = true;
    getVersion()
      .then((appVersion) => {
        appVersionCache = appVersion;
        if (active) setVersion(appVersion);
      })
      .catch((error: unknown) => {
        reportFrontendError(
          "[EditionAboutSection] Failed to load app version",
          error,
        );
      });
    return () => {
      active = false;
    };
  }, []);

  const open = useCallback(
    (url: string) =>
      void settingsApi.openExternal(url).catch((error: unknown) => {
        reportFrontendError(
          "[EditionAboutSection] Failed to open external URL",
          error,
        );
        toast.error(sanitizeDisplayError(error));
      }),
    [],
  );
  // 控制台在应用自己的窗口里打开；下载页、文档、开源项目仍用浏览器
  const openConsole = useOpenRelayConsole();
  // 控制台窗口里的网页登录是单独的一份：公用电脑上用完、或想换账号时清掉
  const clearConsoleLogin = async () => {
    if (clearingConsoleRef.current) return;
    clearingConsoleRef.current = true;
    setClearingConsole(true);
    try {
      await clearRelayConsoleLogin(t("luchikey.account.windowTitle"));
      toast.success(t("luchikey.account.signedOut"));
    } catch (error) {
      reportFrontendError(
        "[EditionAboutSection] Failed to clear console login",
        error,
      );
      toast.error(
        t("luchikey.account.signOutFailed", {
          error: sanitizeDisplayError(error),
        }),
      );
    } finally {
      clearingConsoleRef.current = false;
      setClearingConsole(false);
    }
  };

  const handleAutoUpdateChange = useCallback(
    async (enabled: boolean) => {
      if (!onAutoSave || !refreshAutoUpdate || !startAutoDownload) return;
      if (autoUpdateSavingRef.current) return;
      autoUpdateSavingRef.current = true;
      setSavingAutoUpdate(true);
      try {
        const saved = await onAutoSave({ autoUpdateEnabled: enabled });
        if (!saved) return;
        await refreshAutoUpdate();
        providersApi.updateTrayMenu().catch((error: unknown) => {
          reportFrontendError(
            "[EditionAboutSection] Failed to update tray menu",
            error,
          );
        });
        if (enabled) void startAutoDownload();
      } finally {
        autoUpdateSavingRef.current = false;
        setSavingAutoUpdate(false);
      }
    },
    [onAutoSave, refreshAutoUpdate, startAutoDownload],
  );

  const executeInstall = useCallback(
    async (options?: { waitForActive?: boolean }) => {
      if (!resetDismiss || isInstalling || autoUpdateDownloading) return;
      setInstallError(null);
      setInstallUacCancelled(false);
      setInstallNeedsRecovery(false);
      setWaitingForActive(Boolean(options?.waitForActive));
      setIsInstalling(true);
      try {
        resetDismiss();
        const installed = options
          ? await settingsApi.installUpdateAndRestart(options)
          : await settingsApi.installUpdateAndRestart();
        if (!installed) {
          clearUpdate?.();
          clearDownloadProgress?.();
          void refreshAutoUpdate?.();
          toast.success(t("settings.upToDate"), { closeButton: true });
        }
      } catch (error) {
        reportFrontendError("[EditionAboutSection] Update failed", error);
        const rawText = extractErrorMessage(error);
        const uacCancelled = isUacCancelledError(rawText);
        const needsRecovery = needsAppRestartRecovery(rawText);
        const errText = sanitizeDisplayError(
          uacCancelled ? stripUacCancelledPrefix(rawText) : error,
        );
        setInstallError(
          errText ||
            (uacCancelled
              ? t("luchikey.errors.updateUacCancelledDesc", {
                  defaultValue:
                    "安装前已暂停本地代理与单实例保护，建议点击「重启应用恢复」恢复正常运行。",
                })
              : ""),
        );
        setInstallUacCancelled(uacCancelled);
        setInstallNeedsRecovery(needsRecovery);
        clearDownloadProgress?.();
        void refreshAutoUpdate?.();
        if (needsRecovery) {
          toast.error(
            uacCancelled
              ? t("luchikey.errors.updateUacCancelledTitle", {
                  defaultValue: "已取消管理员授权，更新未安装",
                })
              : t("autoUpdate.installFailed"),
            {
              description:
                errText ||
                (uacCancelled
                  ? t("luchikey.errors.updateUacCancelledDesc", {
                      defaultValue:
                        "安装前已暂停本地代理与单实例保护，建议点击「重启应用恢复」恢复正常运行。",
                    })
                  : undefined),
              closeButton: true,
              duration: 10000,
              action: {
                label: t("luchikey.errors.updateRestartToRecover", {
                  defaultValue: "重启应用恢复",
                }),
                onClick: () => {
                  void settingsApi.restartAppToRecover().catch(() => {});
                },
              },
            },
          );
        } else {
          toast.error(t("autoUpdate.installFailed"), {
            description: errText || undefined,
            closeButton: true,
          });
        }
      } finally {
        setIsInstalling(false);
        setWaitingForActive(false);
        setConfirmInstallOpen(false);
      }
    },
    [
      autoUpdateDownloading,
      clearDownloadProgress,
      clearUpdate,
      isInstalling,
      refreshAutoUpdate,
      resetDismiss,
      setIsInstalling,
      t,
    ],
  );

  const handleCheckUpdate = useCallback(async () => {
    if (!checkUpdate || !resetDismiss) return;
    if (hasUpdate) {
      if (isPortable || !autoUpdateSupported) {
        try {
          await settingsApi.openPortableUpdateDownload(
            updateInfo?.availableVersion ?? "",
          );
        } catch (error) {
          reportFrontendError(
            "[EditionAboutSection] Portable update failed",
            error,
          );
          toast.error(t("settings.updateFailed"), {
            description: sanitizeDisplayError(error) || undefined,
            closeButton: true,
          });
        }
        return;
      }

      if (isInstalling || autoUpdateDownloading) return;
      if (activeConnections > 0) {
        setConfirmInstallOpen(true);
        return;
      }
      await executeInstall();
      return;
    }

    setInstallError(null);
    setInstallUacCancelled(false);
    setInstallNeedsRecovery(false);
    try {
      const available = await checkUpdate();
      if (!available) {
        toast.success(t("settings.upToDate"), { closeButton: true });
      }
    } catch (error) {
      reportFrontendError("[EditionAboutSection] Check update failed", error);
      toast.error(t("settings.checkUpdateFailed"), {
        description: sanitizeDisplayError(error) || undefined,
        closeButton: true,
        action: {
          label: t("settings.openDownloadPage"),
          onClick: () => open(downloadUrl),
        },
      });
    }
  }, [
    activeConnections,
    autoUpdateDownloading,
    autoUpdateSupported,
    checkUpdate,
    downloadUrl,
    executeInstall,
    hasUpdate,
    isInstalling,
    isPortable,
    open,
    resetDismiss,
    t,
    updateInfo?.availableVersion,
  ]);

  const handleRecheckUpdate = useCallback(async () => {
    if (!checkUpdate) return;
    setInstallError(null);
    setInstallUacCancelled(false);
    setInstallNeedsRecovery(false);
    try {
      const available = await checkUpdate();
      if (!available) {
        clearUpdate?.();
        toast.success(t("settings.upToDate"), { closeButton: true });
      }
    } catch (error) {
      reportFrontendError("[EditionAboutSection] Recheck update failed", error);
      toast.error(t("settings.checkUpdateFailed"), {
        description: sanitizeDisplayError(error) || undefined,
        closeButton: true,
        action: {
          label: t("settings.openDownloadPage"),
          onClick: () => open(downloadUrl),
        },
      });
    }
  }, [checkUpdate, clearUpdate, downloadUrl, open, t]);

  return (
    <div className="divide-y divide-border overflow-hidden rounded-panel border border-border bg-surface">
      <div className="flex flex-wrap items-center gap-4 px-5 py-4">
        <img
          src={luchikeyLogo}
          alt=""
          draggable={false}
          className="h-10 w-10 shrink-0 rounded-lg"
        />
        <div className="min-w-0 flex-1">
          <div className="text-title text-fg-1">{EDITION.appName}</div>
          <div className="flex flex-wrap items-center gap-2 text-caption text-fg-2">
            <span className="tabular-nums">
              {version
                ? `${t("common.version")} v${version}`
                : `${t("common.version")} ${t("common.unknown")}`}
            </span>
            {isPortable && (
              <Badge
                variant="secondary"
                className="gap-1 px-1.5 py-0 text-badge"
              >
                <Info aria-hidden="true" className="h-3 w-3" />
                {t("settings.portableMode")}
              </Badge>
            )}
            {isFallbackCn && (
              <Badge
                variant="secondary"
                className="gap-1 px-1.5 py-0 text-badge"
                title={relayOrigin}
              >
                {t("luchikey.about.fallbackCnBadge")}
              </Badge>
            )}
          </div>
        </div>
        {selfUpdateActive ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant={hasUpdate && !installNeedsRecovery ? "solid" : "neutral"}
              size="regular"
              onClick={() => void handleCheckUpdate()}
              disabled={isChecking || isDownloading || autoUpdateDownloading}
            >
              {isDownloading || autoUpdateDownloading ? (
                <>
                  <Loader2
                    aria-hidden="true"
                    className="h-3.5 w-3.5 motion-safe:animate-spin"
                  />
                  {progressText
                    ? `${t("settings.updating")} ${progressText}`
                    : t("settings.updating")}
                </>
              ) : hasUpdate ? (
                <>
                  <Download aria-hidden="true" className="h-3.5 w-3.5" />
                  {isPortable || !autoUpdateSupported
                    ? t("settings.goToDownloadVersion", {
                        version: updateInfo?.availableVersion ?? "",
                      })
                    : t("settings.updateTo", {
                        version: updateInfo?.availableVersion ?? "",
                      })}
                </>
              ) : isChecking ? (
                <>
                  <RefreshCw
                    aria-hidden="true"
                    className="h-3.5 w-3.5 motion-safe:animate-spin"
                  />
                  {t("settings.checking")}
                </>
              ) : (
                <>
                  <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
                  {t("settings.checkForUpdates")}
                </>
              )}
            </Button>
            {hasUpdate && !isDownloading && !autoUpdateDownloading && (
              <Button
                type="button"
                variant="quiet"
                size="compact"
                onClick={() => void handleRecheckUpdate()}
                disabled={isChecking}
                aria-label={t("settings.checkForUpdates")}
                title={t("settings.checkForUpdates")}
              >
                <RefreshCw
                  aria-hidden="true"
                  className={
                    isChecking
                      ? "h-3.5 w-3.5 motion-safe:animate-spin"
                      : "h-3.5 w-3.5"
                  }
                />
                {t("settings.checkForUpdates")}
              </Button>
            )}
          </div>
        ) : (
          <Button
            type="button"
            variant="neutral"
            size="regular"
            onClick={() =>
              void invoke("check_for_updates").catch(() => open(downloadUrl))
            }
          >
            <Download aria-hidden="true" className="h-3.5 w-3.5" />
            {t("luchikey.about.getNewVersion")}
          </Button>
        )}
      </div>

      {selfUpdateActive && hasUpdate && updateInfo && (
        <div className="space-y-1 px-5 py-4 text-body">
          <p className="font-medium text-fg-1">
            {t("settings.updateAvailable", {
              version: updateInfo.availableVersion,
            })}
          </p>
          {updateInfo.notes && (
            <div className="space-y-1">
              <p
                className={`whitespace-pre-line text-fg-2 ${
                  notesExpanded ? "" : "line-clamp-3"
                }`}
              >
                {updateInfo.notes}
              </p>
              {(updateInfo.notes.length > 140 ||
                updateInfo.notes.includes("\n")) && (
                <button
                  type="button"
                  onClick={() => setNotesExpanded((prev) => !prev)}
                  className="text-caption font-medium text-action-text hover:underline"
                >
                  {notesExpanded ? t("common.collapse") : t("common.expand")}
                </button>
              )}
            </div>
          )}
          {isPortable ? (
            <p className="text-fg-2">
              {isLinux
                ? t("settings.portableUpdateHintLinux")
                : t("settings.portableUpdateHint")}
            </p>
          ) : !autoUpdateSupported ? (
            <p className="text-fg-2">
              {formatSelfInstallBlockReason(
                selfInstallBlockReason,
                t,
                isMacOs,
                isLinux,
              )}
            </p>
          ) : null}
          {!isPortable &&
            autoUpdateSupported &&
            (activeConnections > 0 || routingInUse) && (
              <p
                data-testid="about-update-routing-hint"
                className="text-caption text-warning-text"
              >
                {activeConnections > 0
                  ? t("luchikey.errors.updateActiveRoutingHint", {
                      count: activeConnections,
                      defaultValue: `当前有 ${activeConnections} 个活跃对话，点击更新前会先确认是否等待完成。`,
                    })
                  : t("autoUpdate.readyBodyRouting")}
              </p>
            )}
          {isDownloading && progressText ? (
            <p className="flex items-center gap-1.5 text-fg-2">
              <Loader2
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0 motion-safe:animate-spin"
              />
              {`${t("settings.updating")} ${progressText}`}
            </p>
          ) : autoUpdateEnabled && autoUpdateSupported && !isPortable ? (
            <>
              {readyUpdate?.version === updateInfo.availableVersion ? (
                <p className="flex items-center gap-1.5 text-fg-2">
                  <CheckCircle2
                    aria-hidden="true"
                    className="h-3.5 w-3.5 shrink-0 text-success-text"
                  />
                  {t("autoUpdate.downloadedInline")}
                </p>
              ) : autoUpdateDownloading ? (
                <p className="flex items-center gap-1.5 text-fg-2">
                  <Loader2
                    aria-hidden="true"
                    className="h-3.5 w-3.5 shrink-0 motion-safe:animate-spin"
                  />
                  {t("autoUpdate.downloadingInline")}
                  {progressText ? ` (${progressText})` : ""}
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      )}

      {selfUpdateActive &&
        !isChecking &&
        !isDownloading &&
        !autoUpdateDownloading &&
        (updateError || installError) &&
        (() => {
          const isUacCancelNotice = Boolean(
            installError &&
              (installUacCancelled ||
                isUacCancelledError(installError) ||
                /已取消管理员授权|用户取消了管理员授权/i.test(installError)),
          );
          const headline = isUacCancelNotice
            ? t("luchikey.errors.updateUacCancelledTitle", {
                defaultValue: "已取消管理员授权，更新未安装",
              })
            : installError
              ? t("autoUpdate.installFailed")
              : t("settings.checkUpdateFailed");
          const detail = sanitizeDisplayError(
            installError
              ? isUacCancelNotice
                ? stripUacCancelledPrefix(installError)
                : installError
              : updateError,
          );
          const message =
            detail && detail !== headline ? `${headline}: ${detail}` : headline;

          return (
            <div className="px-5 py-3">
              <div
                role="alert"
                data-testid="about-update-error"
                className={cn(
                  "flex flex-wrap items-center justify-between gap-2 rounded-control border px-3 py-2.5 text-caption forced-colors:border-[CanvasText]",
                  isUacCancelNotice
                    ? "border-[color-mix(in_srgb,var(--warning)_35%,transparent)] bg-warning-soft text-warning-text"
                    : "border-[color-mix(in_srgb,var(--danger)_30%,transparent)] bg-danger-soft text-danger-text",
                )}
              >
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <AlertTriangle
                    aria-hidden="true"
                    className="mt-0.5 h-4 w-4 shrink-0"
                  />
                  <span className="min-w-0 break-words">{message}</span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {installError && installNeedsRecovery && (
                    <Button
                      type="button"
                      variant="solid"
                      size="compact"
                      data-testid="about-restart-to-recover"
                      onClick={() =>
                        void settingsApi.restartAppToRecover().catch(() => {})
                      }
                    >
                      {t("luchikey.errors.updateRestartToRecover", {
                        defaultValue: "重启应用恢复",
                      })}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="quiet"
                    size="compact"
                    onClick={() => open(downloadUrl)}
                  >
                    <Download aria-hidden="true" className="h-3 w-3" />
                    {t("settings.openDownloadPage")}
                  </Button>
                  <Button
                    type="button"
                    variant="quiet"
                    size="compact"
                    onClick={() =>
                      void (!installError && hasUpdate
                        ? handleRecheckUpdate()
                        : handleCheckUpdate())
                    }
                  >
                    <RefreshCw aria-hidden="true" className="h-3 w-3" />
                    {t("common.retry")}
                  </Button>
                </div>
              </div>
            </div>
          );
        })()}

      {!EDITION.selfUpdateEnabled && (
        <p className="px-5 py-3 text-caption text-fg-2">
          {t("luchikey.about.noSelfUpdate")}
        </p>
      )}

      {selfUpdateActive && onAutoSave && (
        <SettingsRow
          className="px-5 py-4"
          label={t("autoUpdate.toggle")}
          help={{
            title: t("autoUpdate.toggle"),
            body: t("autoUpdate.toggleHelp"),
          }}
          description={
            autoUpdateSupported
              ? undefined
              : isMacOs
                ? t("luchikey.relayFlows.autoUpdateUnsupportedMac", {
                    defaultValue:
                      "当前 macOS 运行位置不支持自动更新（请将应用拖入「应用程序」目录后重试）",
                  })
                : t("autoUpdate.unsupported")
          }
          control={
            <Switch
              checked={autoUpdateEnabled && autoUpdateSupported}
              disabled={!autoUpdateSupported || savingAutoUpdate}
              onCheckedChange={(value) => void handleAutoUpdateChange(value)}
              aria-label={t("autoUpdate.toggle")}
            />
          }
        />
      )}

      <div className="flex flex-wrap items-center gap-2 px-5 py-4">
        <Button
          type="button"
          variant="neutral"
          size="compact"
          onClick={() => void openConsole("dashboard")}
        >
          <Globe aria-hidden="true" className="h-3.5 w-3.5" />
          {t("luchikey.bar.console")}
        </Button>
        <Button
          type="button"
          variant="neutral"
          size="compact"
          onClick={() => void openConsole("keys")}
        >
          <KeyRound aria-hidden="true" className="h-3.5 w-3.5" />
          {t("luchikey.setup.getKey")}
        </Button>
        <Button
          type="button"
          variant="neutral"
          size="compact"
          onClick={() => open(docsUrl)}
        >
          <BookOpen aria-hidden="true" className="h-3.5 w-3.5" />
          {t("luchikey.about.docs")}
        </Button>
        <Button
          type="button"
          variant="neutral"
          size="compact"
          onClick={() => void openConsole("tutorial")}
        >
          <Compass aria-hidden="true" className="h-3.5 w-3.5" />
          {t("luchikey.aboutExtra.tutorial")}
        </Button>
        <Button
          type="button"
          variant="neutral"
          size="compact"
          onClick={() => openDesktopGuide()}
        >
          <CircleHelp aria-hidden="true" className="h-3.5 w-3.5" />
          {t("luchikey.nav.desktopGuide")}
        </Button>
        {usageEnabled && (
          <AnnualReportEntryButton onClick={() => setAnnualReportOpen(true)} />
        )}
        <LegalDocumentsButton />
        {selfUpdateActive && (
          <Button
            type="button"
            variant="neutral"
            size="compact"
            onClick={() =>
              void invoke("check_for_updates").catch(() => open(downloadUrl))
            }
          >
            <Download aria-hidden="true" className="h-3.5 w-3.5" />
            {t("luchikey.about.getNewVersion")}
          </Button>
        )}
        {signedIn && (
          <Button
            type="button"
            variant="quiet"
            size="compact"
            disabled={clearingConsole}
            title={t("luchikey.account.signOutHint")}
            onClick={() => void clearConsoleLogin()}
          >
            {clearingConsole ? (
              <Loader2
                aria-hidden="true"
                className="h-3.5 w-3.5 motion-safe:animate-spin"
              />
            ) : (
              <LogOut aria-hidden="true" className="h-3.5 w-3.5" />
            )}
            {t("luchikey.account.signOutTitle")}
          </Button>
        )}
      </div>

      <NetworkSelfCheckPanel variant="inline" />

      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4">
        <p className="min-w-0 flex-1 text-caption text-fg-2">
          {t("luchikey.about.openSource", { upstream: EDITION.upstreamName })}
        </p>
        <Button
          type="button"
          variant="quiet"
          size="compact"
          onClick={() => open(EDITION.upstreamUrl)}
        >
          <Github aria-hidden="true" className="h-3.5 w-3.5" />
          {t("luchikey.about.viewUpstream")}
        </Button>
      </div>
      {confirmInstallOpen && (
        <UpdateInstallConfirmDialog
          open
          activeConnections={activeConnections}
          installing={isInstalling}
          waitingForActive={waitingForActive}
          onWaitAndInstall={() => void executeInstall({ waitForActive: true })}
          onInstallNow={() => void executeInstall({ waitForActive: false })}
          onCancel={() => setConfirmInstallOpen(false)}
        />
      )}
      {usageEnabled && annualReportOpen && (
        <Suspense fallback={null}>
          <AnnualReportModal
            open={annualReportOpen}
            onOpenChange={setAnnualReportOpen}
          />
        </Suspense>
      )}
    </div>
  );
}

function LegalDocumentsButton() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="neutral"
        size="compact"
        onClick={() => setOpen(true)}
      >
        <FileText aria-hidden="true" className="h-3.5 w-3.5" />
        {t("luchikey.auth.legal.entry")}
      </Button>
      <AgreementDocumentsDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
