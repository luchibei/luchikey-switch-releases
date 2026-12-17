import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EDITION } from "@/config/edition";
import { useUpdate, useUpdateDownloadProgress } from "@/contexts/UpdateContext";
import { settingsApi } from "@/lib/api";
import { formatDownloadProgress } from "@/lib/updater";
import { toast } from "@/lib/toast";
import { isTextEditableTarget } from "@/utils/domUtils";
import { extractErrorMessage } from "@/utils/errorUtils";

// 提示挂着时多久重取一次路由状态（本机 IPC，开销可忽略）
const ROUTING_REFRESH_MS = 5000;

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
    downloadProgress: updateProgress,
    clearDownloadProgress,
    isDismissed,
    dismissUpdate,
    isInstalling,
    setIsInstalling,
    refreshAutoUpdate,
    resetDismiss,
    clearUpdate,
  } = useUpdate();
  const contextProgress = useUpdateDownloadProgress();
  const downloadProgress = contextProgress ?? updateProgress ?? null;
  const [localInstalling, setLocalInstalling] = useState(false);
  const progressLabel = formatDownloadProgress(downloadProgress);
  const installing = isInstalling ?? localInstalling;
  const setInstallingState = setIsInstalling ?? setLocalInstalling;

  const ready = !!readyUpdate;
  // 便携版、deb / rpm 等装不了包：提示照样出，按钮改成去下载页
  const manual = !ready && !autoUpdateSupported;
  const version = readyUpdate?.version ?? updateInfo?.availableVersion;
  // 后台正在下载时先不问，下好了再问；用户自己点的更新也会走下载，这时提示要留着显示进度
  const visible =
    !hidden &&
    !!version &&
    !isDismissed &&
    (ready || installing || !autoUpdateDownloading);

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

  const handleInstall = useCallback(async () => {
    if (installing) return;
    setInstallingState(true);
    try {
      resetDismiss();
      const installed = await settingsApi.installUpdateAndRestart();
      if (!installed) {
        // 服务器上已经没有更新了（版本被撤回）：后端不再报这个包，提示随之收起
        clearUpdate?.();
        clearDownloadProgress?.();
        setInstallingState(false);
        await refreshAutoUpdate();
      }
    } catch (error) {
      console.error("[AutoUpdatePrompt] Install failed", error);
      toast.error(t("autoUpdate.installFailed"), {
        description: extractErrorMessage(error) || undefined,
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
      clearDownloadProgress?.();
      setInstallingState(false);
      void refreshAutoUpdate();
    }
  }, [
    clearDownloadProgress,
    clearUpdate,
    installing,
    refreshAutoUpdate,
    resetDismiss,
    setInstallingState,
    t,
  ]);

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

  if (!visible) return null;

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
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-auto absolute bottom-16 end-4 z-30 w-[264px] max-w-[calc(100%-2rem)] rounded-panel border border-border bg-surface px-3 pb-3 pt-2 shadow-v7-lg duration-200 animate-in fade-in slide-in-from-bottom-2 motion-reduce:animate-none"
    >
      {/* 图标放进标题行，文字和按钮共用卡片的左右内边距：两个按钮等宽铺满，左右两边都对齐 */}
      <div className="flex flex-col gap-0.5">
        <p className="flex items-center gap-1.5 text-body font-medium text-fg-1">
          <Download className="h-3.5 w-3.5 shrink-0 text-action-text" />
          {t(ready ? "autoUpdate.readyTitle" : "luchikey.updatePrompt.title", {
            version,
          })}
        </p>
        {/* 缩进 = 图标宽 14px + 间距 6px，和标题文字左对齐 */}
        <p className="ps-5 text-caption text-fg-2">{body}</p>
        {installing && progressLabel && (
          <p className="ps-5 text-caption tabular-nums text-fg-2">
            {progressLabel}
          </p>
        )}
        <div className="grid grid-cols-2 gap-1.5 pt-2">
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
              manual ? handleOpenDownload() : void handleInstall()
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
        </div>
      </div>
    </div>
  );
}
