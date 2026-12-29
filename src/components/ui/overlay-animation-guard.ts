import * as React from "react";

// 等 1 个绘制帧（约 16ms@60Hz）后再保持 32ms，总锁长 <= 50ms：
// 既保证慢帧提交期间同帧双触发不被提前放行，又不吞掉用户正常连点。
const TRANSITION_LOCK_MS = 32;

export const OVERLAY_MOTION_CLASS =
  "[animation-timing-function:cubic-bezier(0.2,0,0,1)] data-[state=open]:animate-in data-[state=open]:[animation-duration:180ms] data-[state=closed]:animate-out data-[state=closed]:[animation-duration:120ms] data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2";

export interface OverlayAnimationGuard {
  isTransitioning: () => boolean;
  beginTransition: () => void;
  clearTransition: () => void;
}

export function useOverlayAnimationGuard(): OverlayAnimationGuard {
  const transitioningRef = React.useRef(false);
  const rafRef = React.useRef<number>();
  const timerRef = React.useRef<number>();

  const clearTransition = React.useCallback(() => {
    transitioningRef.current = false;
    if (rafRef.current !== undefined) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = undefined;
    }
    if (timerRef.current !== undefined) {
      window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
  }, []);

  const beginTransition = React.useCallback(() => {
    clearTransition();
    transitioningRef.current = true;
    if (typeof window.requestAnimationFrame === "function") {
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = undefined;
        timerRef.current = window.setTimeout(
          clearTransition,
          TRANSITION_LOCK_MS,
        );
      });
    } else {
      timerRef.current = window.setTimeout(clearTransition, TRANSITION_LOCK_MS);
    }
  }, [clearTransition]);

  React.useEffect(() => clearTransition, [clearTransition]);

  return React.useMemo(
    () => ({
      isTransitioning: () => transitioningRef.current,
      beginTransition,
      clearTransition,
    }),
    [beginTransition, clearTransition],
  );
}
