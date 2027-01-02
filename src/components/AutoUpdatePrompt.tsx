import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { UpdateInstallConfirmDialog } from "@/components/UpdateInstallConfirmDialog";
import { EDITION } from "@/config/edition";
import {
  useUpdate,
  useUpdateActiveConnections,
  useUpdateDownloadProgress,
} from "@/contexts/UpdateContext";
import { useUpdateDrainProgress } from "@/contexts/updateDrainStore";
import { settingsApi } from "@/lib/api";
import {
  formatDownloadProgress,
  isUacCancelledError,
  needsAppRestartRecovery,
  stripUacCancelledPrefix,
} from "@/lib/updater";
import { toast } from "@/lib/toast";
import { isTextEditableTarget } from "@/utils/domUtils";
import { extractErrorMessage } from "@/utils/errorUtils";

// 提示挂着时多久重取一次路由状态（本机 IPC，开销可忽略）
const ROUTING_REFRESH_MS = 5000;
const OPEN_MODAL_SELECTOR =
  '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

function hasOpenModal(): boolean {
  if (typeof document === "undefined") return false;
  return document.querySelector(OPEN_MODAL_SELECTOR) !== null;
}

/**
 * 有新版本时，主界面内容区右下角的提示。自动下载开着就等下好再问；没开（默认）就直接问，
 * 点了才下载。只有侧栏红点的话，几乎没人知道有新版。
 * 装不装由用户点：CC Switch 一重启，经本地路由的请求会被切断。
 */
export function AutoUpdatePrompt({
  hidden = false,
}: {
  hidden?: boolean;
} = {}) {
  const { t } = useTranslation();
  const {
    readyUpdate,
    updateInfo,
    autoUpdateSupported,
    autoUpdateDownloading,
    routingInUse,
    pendingConfirmInstall,
    dismissConfirmInstall,
    downloadProgress: updateProgress,
    clearDownloadProgress,
    drainProgress: updateDrainProgress,
    clearDrainProgress,
    isDismissed,
    dismissUpdate,
    isInstalling,
    setIsInstalling,
    refreshAutoUpdate,
    resetDismiss,
    clearUpdate,
  } = useUpdate();
  const activeConnections = useUpdateActiveConnections();
  const contextProgress = useUpdateDownloadProgress();
  const contextDrainProgress = useUpdateDrainProgress?.() ?? null;
  const downloadProgress = contextProgress ?? updateProgress ?? null;
  const drainProgress = contextDrainProgress ?? updateDrainProgress ?? null;
  const [localInstalling, setLocalInstalling] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [waitingForActive, setWaitingForActive] = useState(false);
  const [drainActionBusy, setDrainActionBusy] = useState<
    "cancel" | "force" | null
  >(null);
  const drainCancelledRef = useRef(false);
  const progressLabel = formatDownloadProgress(downloadProgress);
  const installing = isInstalling ?? localInstalling;
  const setInstallingState = setIsInstalling ?? setLocalInstalling;

  const ready = !!readyUpdate;
  // 便携版、deb / rpm 等装不了包：提示照样出，按钮改成去下载页
  const manual = !ready && !autoUpdateSupported;
  const version = readyUpdate?.version ?? updateInfo?.availableVersion;
  // 后台正在下载时先不问，下好了再问；用户自己点的更新也会走下载，这时提示要留着显示进度
  const wantsPrompt =
    Boolean(version) &&
    !isDismissed &&
    !hidden &&
    !(autoUpdateDownloading && !ready && !installing);

  const [modalOpen, setModalOpen] = useState(() =>
    wantsPrompt ? hasOpenModal() : false,
  );

  // 避让打开态模态框（LocalRoutingNotice / LuchiKeyWhatsNewDialog / NoticePopup 等），避免右下角叠层冲突；
  // 仅在提示实际准备展示时挂载全局 MutationObserver，空闲期零监听开销。
  useEffect(() => {
    if (!wantsPrompt) {
      setModalOpen(false);
      return;
    }
    if (typeof document === "undefined") return;
    const sync = () => setModalOpen(hasOpenModal());
    sync();
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(sync);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["role", "data-state"],
    });
    return () => observer.disconnect();
  }, [wantsPrompt]);

  const visible = wantsPrompt && !modalOpen;

  // 显示期间定时重取状态：用户可能在提示挂着时才开路由，「请求会中断」的警告要跟上；
  // 窗口隐藏时跳过轮询并在回到前台时立即补刷。
  useEffect(() => {
    if (!visible) return;
    if (typeof document === "undefined" || !document.hidden) {
      void refreshAutoUpdate();
    }
    const onVisibilityChange = () => {
      if (!document.hidden) {
        void refreshAutoUpdate();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    const timer = window.setInterval(() => {
      if (typeof document === "undefined" || !document.hidden) {
        void refreshAutoUpdate();
      }
    }, ROUTING_REFRESH_MS);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.clearInterval(timer);
    };
  }, [visible, refreshAutoUpdate]);

  const handleLater = useCallback(() => {
    if (!version || installing) return;
    dismissUpdate();
  }, [dismissUpdate, installing, version]);

  useEffect(() => {
    if (!visible || installing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.isComposing || event.keyCode === 229) return;
      if (
        document.body.style.overflow === "hidden" ||
        isTextEditableTarget(event.target) ||
        document.querySelector('[role="dialog"],[role="alertdialog"]')
      ) {
        return;
      }
      dismissUpdate();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, installing, dismissUpdate]);

  const handleControlDrain = useCallback(
    async (action: "cancel" | "force") => {
      if (drainActionBusy !== null) return;
      setDrainActionBusy(action);
      if (action === "cancel") {
        drainCancelledRef.current = true;
      }
      try {
        await invoke("control_update_drain", { action });
        if (action === "cancel") {
          clearDrainProgress?.();
          setWaitingForActive(false);
          setConfirmOpen(false);
          dismissConfirmInstall?.();
        }
      } catch (error) {
        if (action === "cancel") {
          drainCancelledRef.current = false;
        }
        toast.error(
          t("luchikey.errors.updateDrainActionFailed", {
            defaultValue: "操作失败，请稍后重试",
          }),
          {
            description: extractErrorMessage(error) || undefined,
            closeButton: true,
          },
        );
      } finally {
        setDrainActionBusy(null);
      }
    },
    [clearDrainProgress, dismissConfirmInstall, drainActionBusy, t],
  );

  const executeInstall = useCallback(
    async (options?: { waitForActive?: boolean }) => {
      if (installing) return;
      drainCancelledRef.current = false;
      clearDrainProgress?.();
      setWaitingForActive(Boolean(options?.waitForActive));
      setInstallingState(true);
      try {
        resetDismiss();
        const installed = options
          ? await settingsApi.installUpdateAndRestart(options)
          : await settingsApi.installUpdateAndRestart();
        if (!installed) {
          const cancelledByUser = drainCancelledRef.current;
          drainCancelledRef.current = false;
          if (!cancelledByUser) {
            // 服务器上已经没有更新了（版本被撤回）：后端不再报这个包，提示随之收起
            clearUpdate?.();
          }
          clearDownloadProgress?.();
          clearDrainProgress?.();
          setInstallingState(false);
          setWaitingForActive(false);
          setConfirmOpen(false);
          dismissConfirmInstall?.();
          await refreshAutoUpdate();
        }
      } catch (error) {
        drainCancelledRef.current = false;
        console.error("[AutoUpdatePrompt] Install failed", error);
        const raw = extractErrorMessage(error);
        const uacCancelled = isUacCancelledError(raw);
        const needsRecovery = needsAppRestartRecovery(raw);
        if (needsRecovery) {
          const stripped = stripUacCancelledPrefix(raw);
          toast.error(
            uacCancelled
              ? t("luchikey.errors.updateUacCancelledTitle", {
                  defaultValue: "已取消管理员授权，更新未安装",
                })
              : t("autoUpdate.installFailed"),
            {
              description:
                stripped ||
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
            description: raw || undefined,
            closeButton: true,
            // 装不上时给一条能走通的路：打开下载页手动装（后端按当前线路选域名）
            action: {
              label: t("luchikey.about.getNewVersion"),
              onClick: () =>
                void invoke("check_for_updates").catch(() =>
                  settingsApi.openExternal(EDITION.downloadUrl).catch(() => {}),
                ),
            },
          });
        }
        clearDownloadProgress?.();
        clearDrainProgress?.();
        setInstallingState(false);
        setWaitingForActive(false);
        setConfirmOpen(false);
        dismissConfirmInstall?.();
        void refreshAutoUpdate();
      }
    },
    [
      clearDownloadProgress,
      clearDrainProgress,
      clearUpdate,
      dismissConfirmInstall,
      installing,
      refreshAutoUpdate,
      resetDismiss,
      setInstallingState,
      t,
    ],
  );

  const handleInstall = useCallback(() => {
    if (installing) return;
    if (activeConnections > 0) {
      setConfirmOpen(true);
      return;
    }
    void executeInstall();
  }, [activeConnections, executeInstall, installing]);

  const handleOpenDownload = useCallback(() => {
    void settingsApi
      .openPortableUpdateDownload(version ?? "")
      .catch(() => settingsApi.openExternal(EDITION.downloadUrl))
      .catch((error) =>
        toast.error(t("settings.updateFailed"), {
          description: extractErrorMessage(error) || undefined,
          closeButton: true,
        }),
      );
    // 已经去下载了，今天不再问
    dismissUpdate();
  }, [dismissUpdate, t, version]);

  const activeConfirmDialogOpen = confirmOpen || pendingConfirmInstall != null;
  const confirmConnections =
    pendingConfirmInstall?.activeConnections ?? activeConnections;

  const confirmDialog = activeConfirmDialogOpen ? (
    <UpdateInstallConfirmDialog
      open
      activeConnections={confirmConnections}
      installing={installing}
      waitingForActive={waitingForActive}
      drainProgress={drainProgress}
      drainActionBusy={drainActionBusy}
      onWaitAndInstall={() => void executeInstall({ waitForActive: true })}
      onInstallNow={() => void executeInstall({ waitForActive: false })}
      onCancel={() => {
        setConfirmOpen(false);
        dismissConfirmInstall?.();
      }}
      onCancelDrain={() => void handleControlDrain("cancel")}
      onForceInstall={() => void handleControlDrain("force")}
    />
  ) : null;

  if (!visible) return confirmDialog;

  const isDraining = (installing && waitingForActive) || drainProgress != null;
  const drainRemainingSecs =
    drainProgress && drainProgress.timeoutSecs > 0
      ? Math.max(0, drainProgress.timeoutSecs - drainProgress.elapsedSecs)
      : null;
  const drainCount = drainProgress
    ? drainProgress.activeRequests
    : Math.max(1, activeConnections);
  const drainLabel = isDraining
    ? drainRemainingSecs !== null
      ? t("luchikey.errors.updateDrainProgress", {
          count: drainCount,
          remaining: drainRemainingSecs,
          defaultValue: `剩余 ${drainCount} 个活跃请求，最多等待 ${drainRemainingSecs} 秒…`,
        })
      : t("luchikey.errors.updateDrainProgressNoTimer", {
          count: drainCount,
          defaultValue: `剩余 ${drainCount} 个活跃请求，正在等待完成…`,
        })
    : null;

  const body = ready
    ? routingInUse
      ? t("autoUpdate.readyBodyRouting")
      : t("autoUpdate.readyBody")
    : manual
      ? t("luchikey.updatePrompt.manualBody")
      : routingInUse
        ? t("luchikey.updatePrompt.bodyRouting")
        : t("luchikey.updatePrompt.body");

  return (
    <>
      {confirmDialog}
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-auto absolute bottom-16 end-4 z-30 w-[264px] max-w-[calc(100%-2rem)] rounded-panel border border-border bg-surface px-3 pb-3 pt-2 shadow-v7-lg duration-200 animate-in fade-in slide-in-from-bottom-2 motion-reduce:animate-none"
      >
        {/* 图标放进标题行，文字和按钮共用卡片的左右内边距：两个按钮等宽铺满，左右两边都对齐 */}
        <div className="flex flex-col gap-0.5">
          <p className="flex items-center gap-1.5 text-body font-medium text-fg-1">
            <Download className="h-3.5 w-3.5 shrink-0 text-action-text" />
            {t(
              ready ? "autoUpdate.readyTitle" : "luchikey.updatePrompt.title",
              {
                version,
              },
            )}
          </p>
          {/* 缩进 = 图标宽 14px + 间距 6px，和标题文字左对齐 */}
          <p className="ps-5 text-caption text-fg-2">{body}</p>
          {drainLabel && (
            <p
              data-testid="update-prompt-drain-status"
              className="ps-5 text-caption tabular-nums text-fg-2"
            >
              {drainLabel}
            </p>
          )}
          {installing && progressLabel && !drainLabel && (
            <p className="ps-5 text-caption tabular-nums text-fg-2">
              {progressLabel}
            </p>
          )}
          <div className="grid grid-cols-2 gap-1.5 pt-2">
            {isDraining ? (
              <>
                <Button
                  type="button"
                  variant="neutral"
                  size="compact"
                  data-testid="update-prompt-drain-cancel"
                  onClick={() => void handleControlDrain("cancel")}
                  disabled={drainActionBusy !== null}
                >
                  {t("luchikey.errors.updateDrainCancel", {
                    defaultValue: "取消等待",
                  })}
                </Button>
                <Button
                  type="button"
                  variant="solid"
                  size="compact"
                  data-testid="update-prompt-drain-force"
                  onClick={() => void handleControlDrain("force")}
                  disabled={drainActionBusy !== null}
                >
                  {drainActionBusy === "force" && (
                    <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" />
                  )}
                  {t("luchikey.errors.updateDrainForce", {
                    defaultValue: "立即安装",
                  })}
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="neutral"
                  size="compact"
                  onClick={handleLater}
                  disabled={installing}
                >
                  {t("autoUpdate.later")}
                </Button>
                <Button
                  type="button"
                  variant="solid"
                  size="compact"
                  onClick={() =>
                    manual ? handleOpenDownload() : handleInstall()
                  }
                  disabled={installing}
                >
                  {installing ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" />
                      {t("settings.updating")}
                    </>
                  ) : (
                    t(
                      ready
                        ? "autoUpdate.installNow"
                        : manual
                          ? "luchikey.updatePrompt.openDownload"
                          : "luchikey.updatePrompt.updateNow",
                    )
                  )}
                </Button>
              </>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
