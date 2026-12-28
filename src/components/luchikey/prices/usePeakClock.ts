import { useRef, useSyncExternalStore } from "react";

const TICK_MS = 60_000;

const listeners = new Set<() => void>();
let timer: number | null = null;
let sharedNowMs: number | null = null;

function notify() {
  for (const listener of listeners) listener();
}

function stopTimer() {
  if (timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
}

function tick() {
  if (typeof document !== "undefined" && document.hidden) return;
  sharedNowMs = Date.now();
  notify();
}

function startTimer() {
  if (typeof window === "undefined") return;
  if (typeof document !== "undefined" && document.hidden) return;
  stopTimer();
  timer = window.setInterval(tick, TICK_MS);
}

function onVisibilityChange() {
  if (typeof document === "undefined") return;
  if (!document.hidden) {
    sharedNowMs = Date.now();
    notify();
    startTimer();
  } else {
    stopTimer();
  }
}

function subscribe(listener: () => void): () => void {
  const first = listeners.size === 0;
  listeners.add(listener);
  if (first && typeof document !== "undefined") {
    startTimer();
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopTimer();
      sharedNowMs = null;
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    }
  };
}

function noopSubscribe(): () => void {
  return () => {};
}

/**
 * 价格页峰谷/分时段叶子组件共用的 60s 时钟选择器：
 * - `enabled=false` 时零订阅、零定时器；
 * - `enabled=true` 时共享单一 60s `setInterval` + `visibilitychange` 监听；
 * - 仅当 `select(nowMs)` 返回的原始值真正跨越峰谷边界变化时才触发叶子重渲染，非边界分钟内零重渲染。
 */
export function usePeakClockSelector<
  T extends string | number | boolean | null,
>(enabled: boolean, select: (nowMs: number) => T): T {
  const mountNowRef = useRef<number | null>(null);
  const prevEnabledRef = useRef<boolean>(enabled);
  if (mountNowRef.current === null || (enabled && !prevEnabledRef.current)) {
    mountNowRef.current = Date.now();
  }
  prevEnabledRef.current = enabled;

  const getSnapshot = () => {
    const ms = enabled
      ? (sharedNowMs ?? mountNowRef.current!)
      : mountNowRef.current!;
    return select(ms);
  };

  return useSyncExternalStore(
    enabled ? subscribe : noopSubscribe,
    getSnapshot,
    getSnapshot,
  );
}
