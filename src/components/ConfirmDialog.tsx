import { useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { AlertTriangle, Info, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";

interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  variant?: "destructive" | "info";
  zIndex?: "base" | "nested" | "alert" | "top";
  /** 可选勾选项：提供 label 即显示，勾选状态经 onConfirm 参数回传 */
  checkboxLabel?: string;
  checkboxDefaultChecked?: boolean;
  pending?: boolean;
  isPending?: boolean;
  /** 支持同步或异步回调：返回 Promise 时自动展示加载态并锁定取消/遮罩/Esc 直到结束 */
  onConfirm: (checkboxChecked: boolean) => unknown;
  onCancel: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}

export function ConfirmDialog({
  isOpen,
  title,
  message,
  confirmText,
  cancelText,
  variant = "destructive",
  zIndex = "alert",
  checkboxLabel,
  checkboxDefaultChecked = false,
  pending = false,
  isPending = false,
  onConfirm,
  onCancel,
  onCloseAutoFocus,
}: ConfirmDialogProps) {
  const { t } = useTranslation();
  const [checkboxChecked, setCheckboxChecked] = useState(
    checkboxDefaultChecked,
  );
  const [internalPending, setInternalPending] = useState(false);
  const confirmingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (isOpen) {
      setCheckboxChecked(checkboxDefaultChecked);
    } else {
      confirmingRef.current = false;
      setInternalPending(false);
    }
  }, [isOpen, checkboxDefaultChecked]);

  const busy = pending || isPending || internalPending;

  const handleConfirm = () => {
    if (busy || confirmingRef.current) return;
    const checked = checkboxLabel ? checkboxChecked : false;
    confirmingRef.current = true;
    let outcome: unknown;
    try {
      outcome = onConfirm(checked);
    } catch (error) {
      confirmingRef.current = false;
      throw error;
    }
    if (
      outcome !== undefined &&
      outcome !== null &&
      typeof (outcome as PromiseLike<unknown>).then === "function"
    ) {
      setInternalPending(true);
      Promise.resolve(outcome)
        .catch(() => {
          // 异步拒绝时保持对话框打开并由调用方提示错误，避免吞错后意外关闭或未捕获异常
        })
        .finally(() => {
          confirmingRef.current = false;
          if (mountedRef.current) {
            setInternalPending(false);
          }
        });
    } else {
      confirmingRef.current = false;
    }
  };

  const IconComponent = variant === "info" ? Info : AlertTriangle;
  const iconClass =
    variant === "info" ? "h-5 w-5 text-fg-1" : "h-5 w-5 text-danger-text";

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !busy) {
          onCancel();
        }
      }}
    >
      <DialogContent
        className="max-w-sm"
        zIndex={zIndex}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (busy) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          event.preventDefault();
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="space-y-3 border-b-0 bg-transparent pb-0">
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
            <IconComponent className={iconClass} />
            {title}
          </DialogTitle>
          <DialogDescription className="whitespace-pre-line text-sm leading-relaxed">
            {message}
          </DialogDescription>
        </DialogHeader>
        {checkboxLabel ? (
          <label className="flex cursor-pointer select-none items-start gap-2 px-6 pt-3">
            <Checkbox
              checked={checkboxChecked}
              disabled={busy}
              onCheckedChange={(value) => setCheckboxChecked(value === true)}
              className="mt-0.5"
            />
            <span className="text-sm leading-relaxed">{checkboxLabel}</span>
          </label>
        ) : null}
        <DialogFooter className="flex gap-2 border-t-0 bg-transparent pt-2 sm:justify-end">
          <Button variant="outline" onClick={onCancel} disabled={busy}>
            {cancelText || t("common.cancel")}
          </Button>
          <Button
            variant={variant === "info" ? "default" : "destructive"}
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={handleConfirm}
          >
            {busy && (
              <Loader2
                aria-hidden="true"
                data-testid="confirm-dialog-spinner"
                className="me-1.5 h-4 w-4 motion-safe:animate-spin"
              />
            )}
            {confirmText || t("common.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
