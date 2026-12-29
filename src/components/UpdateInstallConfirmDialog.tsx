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

export interface UpdateInstallConfirmDialogProps {
  open: boolean;
  activeConnections: number;
  installing: boolean;
  waitingForActive?: boolean;
  onWaitAndInstall: () => void;
  onInstallNow: () => void;
  onCancel: () => void;
}

/**
 * 自动更新重启二次确认弹窗：当本地路由或 WebSocket 存在活跃对话时，
 * 允许用户选择「等待当前对话完成后自动重启」或「立即重启」，防止直接切断在途流式响应。
 */
export function UpdateInstallConfirmDialog({
  open,
  activeConnections,
  installing,
  waitingForActive = false,
  onWaitAndInstall,
  onInstallNow,
  onCancel,
}: UpdateInstallConfirmDialogProps) {
  const { t } = useTranslation();
  const count = Math.max(1, activeConnections);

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

        <DialogFooter className="flex-wrap gap-2">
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
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
