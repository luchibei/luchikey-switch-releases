import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

export type DelayedRouteSkeletonVariant =
  | "page"
  | "inline"
  | "banner"
  | "sidebar"
  | "dialog";

interface DelayedRouteSkeletonProps {
  /** 占位形态：默认 page；Header 按钮用 inline，横幅用 banner，侧栏用 sidebar，懒加载弹窗用 dialog。 */
  variant?: DelayedRouteSkeletonVariant;
  /** 延迟显现毫秒数（默认 150ms）：快加载场景零闪烁。 */
  delayMs?: number;
  className?: string;
  label?: string;
}

/**
 * Apple HIG 轻骨架延迟加载占位（用于 <Suspense>）：
 * - 在 `delayMs`（默认 150ms）内渲染 null，避免快速 chunk 加载产生闪屏。
 * - 超过阈值后以轻透明淡入呈现克制的骨架轮廓。
 * - 严格遵循 `prefers-reduced-motion`（motion-reduce 下无动画与过渡）。
 */
export function DelayedRouteSkeleton({
  variant = "page",
  delayMs = 150,
  className,
  label,
}: DelayedRouteSkeletonProps) {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(delayMs <= 0);

  useEffect(() => {
    if (delayMs <= 0) {
      setVisible(true);
      return;
    }
    const timer = window.setTimeout(() => {
      setVisible(true);
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [delayMs]);

  if (!visible) return null;

  const ariaLabel = label ?? t("common.loading");
  const barClass =
    "rounded-md bg-foreground/[0.07] dark:bg-white/[0.09] motion-safe:animate-pulse motion-reduce:animate-none";
  const fadeClass =
    "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150 motion-reduce:animate-none motion-reduce:transition-none";

  if (variant === "inline") {
    return (
      <span
        role="status"
        aria-live="polite"
        aria-label={ariaLabel}
        data-testid="delayed-route-skeleton"
        data-variant="inline"
        className={cn(
          "inline-flex h-8 w-20 shrink-0 items-center justify-center rounded-full border border-border/50 bg-foreground/[0.04] px-2.5",
          fadeClass,
          className,
        )}
      >
        <span className={cn("h-2.5 w-12 rounded-full", barClass)} />
        <span className="sr-only">{ariaLabel}</span>
      </span>
    );
  }

  if (variant === "banner") {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-label={ariaLabel}
        data-testid="delayed-route-skeleton"
        data-variant="banner"
        className={cn(
          "flex h-10 shrink-0 items-center gap-3 border-b border-border/60 bg-muted/60 px-6",
          fadeClass,
          className,
        )}
      >
        <span className={cn("h-4 w-4 shrink-0 rounded-full", barClass)} />
        <span className={cn("h-3 w-48 max-w-[50%]", barClass)} />
        <span className="sr-only">{ariaLabel}</span>
      </div>
    );
  }

  if (variant === "sidebar") {
    return (
      <aside
        role="status"
        aria-live="polite"
        aria-label={ariaLabel}
        data-testid="delayed-route-skeleton"
        data-variant="sidebar"
        className={cn(
          "flex h-full w-[220px] shrink-0 flex-col gap-3 border-r border-border bg-muted/40 px-3 py-4",
          fadeClass,
          className,
        )}
      >
        <div className={cn("h-8 w-full rounded-lg", barClass)} />
        <div className={cn("h-7 w-4/5 rounded-lg", barClass)} />
        <div className={cn("h-7 w-3/4 rounded-lg", barClass)} />
        <div className={cn("mt-3 h-7 w-full rounded-lg", barClass)} />
        <div className={cn("h-7 w-5/6 rounded-lg", barClass)} />
        <span className="sr-only">{ariaLabel}</span>
      </aside>
    );
  }

  if (variant === "dialog") {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-label={ariaLabel}
        data-testid="delayed-route-skeleton"
        data-variant="dialog"
        className={cn(
          "pointer-events-none fixed inset-x-0 top-14 z-40 flex justify-center px-4",
          fadeClass,
          className,
        )}
      >
        <div className="flex items-center gap-2.5 rounded-full border border-border/70 bg-card/95 px-4 py-2 text-caption text-fg-2 shadow-sm backdrop-blur-md [@media(prefers-reduced-transparency:reduce)]:bg-card [@media(prefers-reduced-transparency:reduce)]:backdrop-blur-none">
          <span
            aria-hidden="true"
            className="h-2 w-2 rounded-full bg-primary/70 motion-safe:animate-pulse motion-reduce:animate-none"
          />
          <span>{ariaLabel}</span>
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={ariaLabel}
      data-testid="delayed-route-skeleton"
      data-variant="page"
      className={cn(
        "flex flex-1 flex-col gap-4 px-6 py-6",
        fadeClass,
        className,
      )}
    >
      <div className="flex items-center justify-between gap-4">
        <div className={cn("h-6 w-40 rounded-lg", barClass)} />
        <div className={cn("h-8 w-24 rounded-full", barClass)} />
      </div>
      <div className="space-y-3 rounded-panel border border-border/60 bg-card/60 p-5">
        <div className={cn("h-4 w-2/5", barClass)} />
        <div className={cn("h-3 w-4/5", barClass)} />
        <div className={cn("h-3 w-3/5", barClass)} />
      </div>
      <div className="space-y-3 rounded-panel border border-border/60 bg-card/60 p-5">
        <div className={cn("h-4 w-1/3", barClass)} />
        <div className={cn("h-3 w-5/6", barClass)} />
      </div>
      <span className="sr-only">{ariaLabel}</span>
    </div>
  );
}
