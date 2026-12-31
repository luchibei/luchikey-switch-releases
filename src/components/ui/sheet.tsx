import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ChevronLeft, X } from "lucide-react";
import {
  AppPageHeader,
  ChromePlacementContext,
  ModalDragStrip,
  TITLE_STRIP,
  usePageHeaderBottom,
  WindowControlsContext,
} from "@/components/shell/AppPageHeader";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DRAG_REGION_ATTR } from "@/lib/platform";
import { useScopedUnsavedChangesTracker } from "@/lib/unsavedChanges";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";

/**
 * 右侧抽屉（v7：圆角 14、大阴影，宽度按内容 420 / 560）。基于 Radix Dialog：
 * Escape 关闭、打开时背景不可操作、关闭后焦点回到触发按钮。
 */
const Sheet = DialogPrimitive.Root;
const SheetTrigger = DialogPrimitive.Trigger;
const SheetClose = DialogPrimitive.Close;

const SheetRequestCloseContext = React.createContext<(() => void) | undefined>(
  undefined,
);
const useSheetRequestClose = () => React.useContext(SheetRequestCloseContext);

function SheetCancelButton({
  fallbackClose,
  onClick,
  ...props
}: React.ComponentProps<typeof Button> & { fallbackClose: () => void }) {
  const requestClose = useSheetRequestClose();
  return (
    <Button
      type="button"
      variant="neutral"
      size="regular"
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) {
          (requestClose ?? fallbackClose)();
        }
      }}
    />
  );
}

interface SheetContentProps
  extends React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
  width?: number;
  /** 右上角关闭按钮的无障碍名字 */
  closeLabel: string;
  /**
   * 点遮罩就关。默认不关、和 DialogContent 一致：抽屉大多是表单，遮罩占了窗口大半，
   * 误点一下就把草稿丢掉。只给没有草稿可丢的抽屉（只读详情、即点即存的开关）打开。
   */
  dismissOnOutsideClick?: boolean;
}

/**
 * 抽屉本体。单独成一个组件是为了在 Portal 里面量页头：Portal 只在打开时挂载子元素，
 * 这里每次打开都重新量，和同样打开时才挂载的 ModalDragStrip 读的是同一时刻的页头。
 * 很多抽屉随页面常驻、只切换 open，要是在 SheetContent 顶层量，量到的是页面挂载时的值，
 * 之后环境变量警告条出现或关掉，抽屉顶边就和拖动条下沿对不上了。
 */
const SheetPanel = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>
>(({ style, ...props }, ref) => {
  const windowControls = React.useContext(WindowControlsContext);
  const inStrip = React.useContext(ChromePlacementContext) === "strip";
  const headerBottom = usePageHeaderBottom();
  // 遮罩上复刻的窗口按钮在页头右端（LuchiKey 外壳里在顶上的标题条里），抽屉铺满整高会把
  // 它们盖住：有按钮时从页头（标题条）下沿开始
  const chromeBottom = inStrip ? TITLE_STRIP.height : headerBottom;
  const top = windowControls ? chromeBottom : undefined;
  return (
    <DialogPrimitive.Content ref={ref} style={{ top, ...style }} {...props} />
  );
});
SheetPanel.displayName = "SheetPanel";

const SheetContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  SheetContentProps
>(
  (
    {
      className,
      children,
      width = 420,
      closeLabel,
      style,
      dismissOnOutsideClick = false,
      onInteractOutside,
      ...props
    },
    ref,
  ) => {
    return (
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-overlay [animation-timing-function:cubic-bezier(0.2,0,0,1)] data-[state=open]:animate-in data-[state=open]:[animation-duration:180ms] data-[state=closed]:animate-out data-[state=closed]:[animation-duration:120ms] data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0">
          <ModalDragStrip />
        </DialogPrimitive.Overlay>
        <SheetPanel
          ref={ref}
          style={{ width, ...style }}
          className={cn(
            "fixed inset-y-0 end-0 z-50 flex max-w-[100vw] flex-col overflow-hidden rounded-s-dialog border-s border-border bg-surface text-fg-1 shadow-v7-lg outline-none [animation-timing-function:cubic-bezier(0.2,0,0,1)] data-[state=open]:animate-in data-[state=open]:[animation-duration:180ms] data-[state=closed]:animate-out data-[state=closed]:[animation-duration:120ms] data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:slide-out-to-right-4 data-[state=open]:slide-in-from-right-4",
            className,
          )}
          onInteractOutside={(event) => {
            onInteractOutside?.(event);
            if (!dismissOnOutsideClick) event.preventDefault();
          }}
          {...props}
        >
          {children}
          <DialogPrimitive.Close
            aria-label={closeLabel}
            className="absolute end-3 top-3 inline-flex h-7 w-7 items-center justify-center rounded-control text-fg-2 transition-colors hover:bg-subtle hover:text-fg-1"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </DialogPrimitive.Close>
        </SheetPanel>
      </DialogPrimitive.Portal>
    );
  },
);
SheetContent.displayName = "SheetContent";

/** 登记整页编辑器的未保存改动，并在返回 / Escape 时配合外层 ConfirmDialog 拦截确认。 */
const SheetPageContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  Omit<
    React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>,
    "title"
  > & {
    title: React.ReactNode;
    /** 返回按钮的无障碍名字 */
    closeLabel: string;
    trackUnsavedChanges?: boolean;
    /** 保存中锁定返回按钮和 Esc，避免异步保存途中半关闭面板 */
    disableClose?: boolean;
  }
>(
  (
    {
      title,
      closeLabel,
      trackUnsavedChanges = true,
      disableClose = false,
      children,
      onEscapeKeyDown,
      onInteractOutside,
      ...props
    },
    ref,
  ) => {
    const { t } = useTranslation();
    const { handlers, isDirty, clearDirty } =
      useScopedUnsavedChangesTracker(trackUnsavedChanges);
    const [confirmingDiscard, setConfirmingDiscard] = React.useState(false);
    const closeTriggerRef = React.useRef<HTMLButtonElement>(null);

    const requestClose = React.useCallback(() => {
      if (disableClose) return;
      if (trackUnsavedChanges && isDirty()) {
        setConfirmingDiscard(true);
        return;
      }
      closeTriggerRef.current?.click();
    }, [disableClose, trackUnsavedChanges, isDirty]);

    return (
      <DialogPrimitive.Portal
        container={document.getElementById("content-area") ?? undefined}
      >
        <DialogPrimitive.Content
          ref={ref}
          className="absolute inset-0 z-[60] flex flex-col bg-app text-fg-1 outline-none"
          onInteractOutside={(event) => {
            onInteractOutside?.(event);
            event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            onEscapeKeyDown?.(event);
            if (event.defaultPrevented) return;
            if (disableClose) {
              event.preventDefault();
              return;
            }
            if (trackUnsavedChanges && isDirty()) {
              event.preventDefault();
              setConfirmingDiscard(true);
            }
          }}
          {...props}
        >
          <DialogPrimitive.Close
            ref={closeTriggerRef}
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
          />
          <AppPageHeader
            variant="app"
            truncateTitle
            title={
              <DialogPrimitive.Title asChild>
                <span {...DRAG_REGION_ATTR}>{title}</span>
              </DialogPrimitive.Title>
            }
            leading={
              <Button
                type="button"
                variant="quiet"
                size="icon-compact"
                className="h-8 w-8"
                aria-label={closeLabel}
                disabled={disableClose}
                onClick={requestClose}
              >
                <ChevronLeft className="h-4 w-4" strokeWidth={1.5} />
              </Button>
            }
          />
          <SheetRequestCloseContext.Provider value={requestClose}>
            <div className="contents" {...handlers}>
              {children}
            </div>
          </SheetRequestCloseContext.Provider>
          <ConfirmDialog
            isOpen={confirmingDiscard}
            title={t("common.unsavedLeaveTitle")}
            message={t("common.unsavedLeaveMessage")}
            confirmText={t("common.unsavedLeaveConfirm")}
            cancelText={t("common.unsavedLeaveCancel")}
            zIndex="top"
            onConfirm={() => {
              clearDirty();
              setConfirmingDiscard(false);
              closeTriggerRef.current?.click();
            }}
            onCancel={() => setConfirmingDiscard(false)}
          />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    );
  },
);
SheetPageContent.displayName = "SheetPageContent";

const SheetHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn("shrink-0 space-y-1 pe-12 ps-5 pt-4", className)}
    {...props}
  />
);

const SheetBody = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn(
      "min-h-0 flex-1 overflow-y-auto scroll-stable overscroll-contain px-5 py-4",
      className,
    )}
    {...props}
  />
));
SheetBody.displayName = "SheetBody";

const SheetFooter = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex shrink-0 items-center justify-end gap-2 border-t border-border px-5 py-3",
      className,
    )}
    {...props}
  />
);

const SheetTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn("text-section", className)}
    {...props}
  />
));
SheetTitle.displayName = "SheetTitle";

const SheetDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("text-caption text-fg-2", className)}
    {...props}
  />
));
SheetDescription.displayName = "SheetDescription";

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetPageContent,
  SheetCancelButton,
  useSheetRequestClose,
  SheetHeader,
  SheetBody,
  SheetFooter,
  SheetTitle,
  SheetDescription,
};
