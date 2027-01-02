import { useTranslation } from "react-i18next";
import { AlertTriangle, Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import type { UpdateDrainProgress } from "@/contexts/UpdateContext";

export interface UpdateInstallConfirmDialogProps {
  open: boolean;
  activeConnections: number;
  installing: boolean;
  waitingForActive?: boolean;
  drainProgress?: UpdateDrainProgress | null;
  drainActionBusy?: "cancel" | "force" | null;
  onWaitAndInstall: () => void;
  onInstallNow: () => void;
  onCancel: () => void;
  onCancelDrain?: () => void;
  onForceInstall?: () => void;
}

/**
 * 自动更新重启二次确认弹窗：当本地路由或 WebSocket 存在活跃对话时，
 * 允许用户选择「等待当前对话完成后自动重启」或「立即重启」，防止直接切断在途流式响应；
 * 排空等待期间实时展示剩余活跃请求数与倒计时，并支持随时「取消等待」或「立即安装」。
 */
export function UpdateInstallConfirmDialog({
  open,
  activeConnections,
  installing,
  waitingForActive = false,
  drainProgress = null,
  drainActionBusy = null,
  onWaitAndInstall,
  onInstallNow,
  onCancel,
  onCancelDrain,
  onForceInstall,
}: UpdateInstallConfirmDialogProps) {
  const { t } = useTranslation();
  const isDraining = (installing && waitingForActive) || drainProgress != null;
  const liveCount = drainProgress
    ? drainProgress.activeRequests
    : Math.max(1, activeConnections);
  const count = Math.max(1, drainProgress?.activeRequests ?? activeConnections);
  const remainingSecs =
    drainProgress && drainProgress.timeoutSecs > 0
      ? Math.max(0, drainProgress.timeoutSecs - drainProgress.elapsedSecs)
      : null;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !installing) onCancel();
      }}
    >
      <DialogContent
        className="max-w-[500px]"
        zIndex="top"
        data-testid="update-install-confirm-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle
              aria-hidden="true"
              className="h-5 w-5 shrink-0 text-warning-text"
            />
            {t("luchikey.errors.updateConfirmTitle", {
              count,
              defaultValue: `当前有 ${count} 个活跃对话正在进行`,
            })}
          </DialogTitle>
          <DialogDescription className="pt-1 leading-relaxed">
            {t("luchikey.errors.updateConfirmDesc", {
              defaultValue:
                "立即重启会中断当前通过本地路由进行的对话。建议等待当前对话完成后自动重启安装。",
            })}
          </DialogDescription>
        </DialogHeader>

        {isDraining && (
          <div
            role="status"
            aria-live="polite"
            data-testid="update-drain-status"
            className="flex items-center gap-2 rounded-control border border-border bg-surface-subtle px-3 py-2 text-caption tabular-nums text-fg-2"
          >
            <Loader2
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0 text-action-text motion-safe:animate-spin"
            />
            <span>
              {remainingSecs !== null
                ? t("luchikey.errors.updateDrainProgress", {
                    count: liveCount,
                    remaining: remainingSecs,
                    defaultValue: `剩余 ${liveCount} 个活跃请求，最多等待 ${remainingSecs} 秒…`,
                  })
                : t("luchikey.errors.updateDrainProgressNoTimer", {
                    count: liveCount,
                    defaultValue: `剩余 ${liveCount} 个活跃请求，正在等待完成…`,
                  })}
            </span>
          </div>
        )}

        <DialogFooter className="flex-wrap gap-2">
          {isDraining && onCancelDrain && onForceInstall ? (
            <>
              <Button
                type="button"
                variant="quiet"
                disabled={drainActionBusy !== null}
                data-testid="update-drain-cancel"
                onClick={onCancelDrain}
              >
                {drainActionBusy === "cancel" && (
                  <Loader2
                    aria-hidden="true"
                    className="h-3.5 w-3.5 motion-safe:animate-spin"
                  />
                )}
                {t("luchikey.errors.updateDrainCancel", {
                  defaultValue: "取消等待",
                })}
              </Button>
              <Button
                type="button"
                variant="neutral"
                disabled={drainActionBusy !== null}
                data-testid="update-drain-force"
                className="border-[color-mix(in_srgb,var(--warning)_55%,var(--border-strong))] text-warning-text hover:bg-warning-soft hover:text-warning-text disabled:border-border disabled:bg-transparent disabled:text-fg-3"
                onClick={onForceInstall}
              >
                {drainActionBusy === "force" && (
                  <Loader2
                    aria-hidden="true"
                    className="h-3.5 w-3.5 motion-safe:animate-spin"
                  />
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
                variant="quiet"
                disabled={installing}
                onClick={onCancel}
              >
                {t("common.cancel", { defaultValue: "取消" })}
              </Button>
              <Button
                type="button"
                variant="neutral"
                disabled={installing}
                data-testid="update-confirm-restart-now"
                className="border-[color-mix(in_srgb,var(--warning)_55%,var(--border-strong))] text-warning-text hover:bg-warning-soft hover:text-warning-text disabled:border-border disabled:bg-transparent disabled:text-fg-3"
                onClick={onInstallNow}
              >
                {installing && !waitingForActive && (
                  <Loader2
                    aria-hidden="true"
                    className="h-3.5 w-3.5 motion-safe:animate-spin"
                  />
                )}
                {t("luchikey.errors.updateConfirmNow", {
                  defaultValue: "立即重启",
                })}
              </Button>
              <Button
                type="button"
                variant="solid"
                disabled={installing}
                data-testid="update-confirm-wait-and-restart"
                onClick={onWaitAndInstall}
              >
                {installing && waitingForActive && (
                  <Loader2
                    aria-hidden="true"
                    className="h-3.5 w-3.5 motion-safe:animate-spin"
                  />
                )}
                {installing && waitingForActive
                  ? t("luchikey.errors.updateConfirmWaiting", {
                      defaultValue: "正在等待当前对话完成…",
                    })
                  : t("luchikey.errors.updateConfirmWait", {
                      defaultValue: "等待当前对话完成后自动重启",
                    })}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
