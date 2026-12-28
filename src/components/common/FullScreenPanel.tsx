import React from "react";
import { createPortal } from "react-dom";
import { ChevronLeft } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/hover-tip";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import {
  FULL_SCREEN_PANEL_ATTRIBUTE,
  isTextEditableTarget,
} from "@/utils/domUtils";
import {
  useScopedUnsavedChangesTracker,
  useUnsavedChangesFlag,
} from "@/lib/unsavedChanges";
import { cn } from "@/lib/utils";

interface FullScreenPanelProps {
  isOpen: boolean;
  title: string;
  /** 标题后的灰字（应用名） */
  subtitle?: React.ReactNode;
  /** 返回按钮的读屏文字，默认「返回」 */
  backLabel?: string;
  /** 页头右侧 */
  actions?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  footer?:
    | React.ReactNode
    | ((actions: { requestClose: () => void }) => React.ReactNode);
  /** Defaults to no motion to avoid revealing the underlying page during panel transitions. */
  motionPreset?: "none" | "slide-from-right";
  /**
   * 覆盖内容区滚动容器的内边距/间距类。默认 `px-6 py-6 space-y-6`。
   * 通过 `cn`(twMerge) 合并，传入如 `pt-3` 只覆盖顶部内边距，其余保持默认。
   */
  contentClassName?: string;
  /**
   * 编辑表单：用户改过内容后，从侧栏、托盘、⌘, 离开或点返回/按 Esc 关闭前会先确认。
   * 只给编辑页打开；授权中心、测速这类页面不需要。
   */
  trackUnsavedChanges?: boolean;
  /** 手动受控脏状态（例如不触发原生 input/change 事件的 CodeMirror 编辑器） */
  dirty?: boolean;
  /** 保存中锁定返回按钮和 Esc，避免异步保存途中半关闭面板 */
  disableClose?: boolean;
}

/** 外壳里的内容区（App 的 <main id="content-area">）：二级页只盖住它，侧栏留着 */
const CONTENT_AREA_ID = "content-area";

let bodyScrollLockCount = 0;
let bodyOverflowBeforeFirstLock: string | null = null;

const lockBodyScroll = () => {
  if (bodyScrollLockCount === 0) {
    bodyOverflowBeforeFirstLock = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  bodyScrollLockCount += 1;
};

const unlockBodyScroll = () => {
  bodyScrollLockCount = Math.max(0, bodyScrollLockCount - 1);
  if (bodyScrollLockCount === 0) {
    document.body.style.overflow = bodyOverflowBeforeFirstLock ?? "";
    bodyOverflowBeforeFirstLock = null;
  }
};

/**
 * 打开着的面板，后打开的在最后。二级页里再开二级页（定价 → 编辑定价、编辑供应商 → 测速）时
 * 每层都在 window 上挂了 ESC 监听，stopPropagation 拦不住同一目标上的其他监听，
 * 所以只让栈顶那层响应，一次 ESC 只退一层。
 */
const openPanelStack: object[] = [];

/**
 * Reusable full-screen panel component
 * Handles portal rendering, header with back button, and footer
 * Uses solid theme colors without transparency
 */
export const FullScreenPanel: React.FC<FullScreenPanelProps> = ({
  isOpen,
  title,
  subtitle,
  backLabel,
  actions,
  onClose,
  children,
  footer,
  contentClassName,
  motionPreset = "none",
  trackUnsavedChanges = false,
  dirty = false,
  disableClose = false,
}) => {
  // 面板关掉后组件可能还挂着：只在打开时登记，关掉即撤销
  const {
    handlers: unsavedChangesHandlers,
    isDirty,
    clearDirty,
  } = useScopedUnsavedChangesTracker(trackUnsavedChanges && isOpen);
  useUnsavedChangesFlag(isOpen && Boolean(dirty));
  const { t } = useTranslation();
  const prefersReducedMotion = usePrefersReducedMotion();
  const shouldSlideFromRight =
    motionPreset === "slide-from-right" && !prefersReducedMotion;
  const [rendered, setRendered] = React.useState(isOpen);
  if (isOpen && !rendered) {
    setRendered(true);
  } else if (!isOpen && rendered && !shouldSlideFromRight) {
    setRendered(false);
  }
  const isExiting = !isOpen && rendered && shouldSlideFromRight;
  const [confirmingDiscard, setConfirmingDiscard] = React.useState(false);
  const confirmingDiscardRef = React.useRef(false);
  confirmingDiscardRef.current = confirmingDiscard;

  React.useEffect(() => {
    if (!isExiting) return;
    const timer = window.setTimeout(() => {
      setRendered(false);
    }, 260);
    return () => window.clearTimeout(timer);
  }, [isExiting]);

  React.useEffect(() => {
    if (!isOpen) {
      setConfirmingDiscard(false);
      return;
    }

    lockBodyScroll();
    return unlockBodyScroll;
  }, [isOpen]);

  // ESC 键关闭面板
  const onCloseRef = React.useRef(onClose);
  const disableCloseRef = React.useRef(disableClose);
  disableCloseRef.current = disableClose;

  React.useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const requestClose = React.useCallback(() => {
    if (disableCloseRef.current) return;
    if (Boolean(dirty) || (trackUnsavedChanges && isDirty())) {
      setConfirmingDiscard(true);
      return;
    }
    onCloseRef.current();
  }, [dirty, trackUnsavedChanges, isDirty]);
  const requestCloseRef = React.useRef(requestClose);
  requestCloseRef.current = requestClose;

  React.useEffect(() => {
    if (!isOpen) return;

    const entry = {};
    openPanelStack.push(entry);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        // 输入法正在组字时，Esc 应交给输入法消候选，不得直接关闭整页
        if (event.isComposing || event.keyCode === 229) {
          return;
        }
        if (confirmingDiscardRef.current) {
          return;
        }
        // 上面还叠着别的面板：交给最上面那层
        if (openPanelStack[openPanelStack.length - 1] !== entry) {
          return;
        }

        // 子组件（例如 Radix 的 Select/Dialog/Dropdown）如果已经消费了 ESC，就不要再关闭整个面板
        if (event.defaultPrevented) {
          return;
        }

        if (isTextEditableTarget(event.target)) {
          return; // 让输入框自己处理 ESC（比如清空、失焦等）
        }

        event.stopPropagation(); // 阻止事件继续冒泡到 window，避免触发 App.tsx 的全局监听
        if (disableCloseRef.current) {
          event.preventDefault();
          return;
        }
        requestCloseRef.current();
      }
    };

    // 使用冒泡阶段监听，让子组件（如 Radix UI）优先处理 ESC
    window.addEventListener("keydown", handleKeyDown, false);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, false);
      const index = openPanelStack.indexOf(entry);
      if (index >= 0) openPanelStack.splice(index, 1);
    };
  }, [isOpen]);

  const renderedFooter =
    typeof footer === "function" ? footer({ requestClose }) : footer;

  const host =
    typeof document !== "undefined"
      ? document.getElementById(CONTENT_AREA_ID)
      : null;

  return createPortal(
    <>
      {rendered && (
        <div
          {...(isOpen ? { [FULL_SCREEN_PANEL_ATTRIBUTE]: "" } : {})}
          data-motion-preset={motionPreset}
          data-state={isOpen ? "open" : "closed"}
          style={{ opacity: 1 }}
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget && isExiting) {
              setRendered(false);
            }
          }}
          className={cn(
            "inset-0 z-[60] flex flex-col bg-app",
            host ? "absolute" : "fixed",
            shouldSlideFromRight &&
              (isOpen
                ? "fullscreen-panel-slide-in"
                : "fullscreen-panel-slide-out pointer-events-none"),
          )}
        >
          <AppPageHeader
            variant="app"
            title={title}
            // 标题里常带用户起的名字，不限长度；必须能收缩截断，否则会把窗口按钮挤出可视区
            truncateTitle
            subtitle={subtitle}
            actions={actions}
            leading={
              <HoverTip content={backLabel ?? t("common.back")}>
                <Button
                  type="button"
                  variant="quiet"
                  size="icon-compact"
                  className="h-8 w-8"
                  disabled={disableClose}
                  onClick={requestClose}
                  aria-label={backLabel ?? t("common.back")}
                >
                  <ChevronLeft className="h-4 w-4" strokeWidth={1.5} />
                </Button>
              </HoverTip>
            }
          />

          <div className="flex-1 overflow-y-auto scroll-stable">
            <div
              className={cn("w-full space-y-6 px-6 py-6", contentClassName)}
              {...unsavedChangesHandlers}
            >
              {children}
            </div>
          </div>

          {renderedFooter && (
            <div className="flex h-14 shrink-0 items-center justify-end gap-2 border-t border-border px-6">
              {renderedFooter}
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        isOpen={confirmingDiscard}
        title={t("common.unsavedLeaveTitle")}
        message={t("common.unsavedLeaveMessage")}
        confirmText={t("common.unsavedLeaveConfirm")}
        cancelText={t("common.unsavedLeaveCancel")}
        zIndex="top"
        onConfirm={() => {
          setConfirmingDiscard(false);
          clearDirty();
          onCloseRef.current();
        }}
        onCancel={() => setConfirmingDiscard(false)}
      />
    </>,
    host ?? document.body,
  );
};
