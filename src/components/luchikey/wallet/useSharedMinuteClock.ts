import { useRef, useSyncExternalStore } from "react";
import {
  isWindowVisible,
  subscribeWindowVisibility,
} from "@/lib/windowActivity";

const TICK_MS = 60_000;

const listeners = new Set<() => void>();
let timer: number | null = null;
let unsubscribeVisibility: (() => void) | null = null;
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
  if (!isWindowVisible()) {
    stopTimer();
    return;
  }
  sharedNowMs = Date.now();
  notify();
}

function startTimer() {
  if (typeof window === "undefined") return;
  if (!isWindowVisible()) return;
  stopTimer();
  timer = window.setInterval(tick, TICK_MS);
}

function onVisibilityChange(visible: boolean) {
  if (visible) {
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
  if (first) {
    startTimer();
    unsubscribeVisibility = subscribeWindowVisibility(onVisibilityChange);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopTimer();
      sharedNowMs = null;
      unsubscribeVisibility?.();
      unsubscribeVisibility = null;
    }
  };
}

function noopSubscribe(): () => void {
  return () => {};
}

function getSnapshot(): number | null {
  return sharedNowMs;
}

function getNullSnapshot(): null {
  return null;
}

/** 立即推进共享分钟时钟（供跨午夜/窗口重置边界触发，同帧刷新全部订阅者） */
export function bumpSharedMinuteClock(): void {
  if (listeners.size === 0) return;
  if (!isWindowVisible()) return;
  sharedNowMs = Date.now();
  notify();
}

/**
 * 钱包订阅卡与平台限额区块共用的单一 60s 分钟时钟（参考 `src/components/quota/useNow.ts`）：
 * 无论挂载多少张卡片，仅维护 1 个 `setInterval(60s)` 与 1 个 `visibilitychange` 监听；
 * 隐藏时暂停、回到前台立即补刷并重启周期，全部卸载后自动释放。
 */
export function useSharedMinuteClock(active = true): number {
  const mountNowRef = useRef<number | null>(null);
  const prevActiveRef = useRef<boolean>(active);
  if (mountNowRef.current === null || (active && !prevActiveRef.current)) {
    mountNowRef.current = Date.now();
  }
  prevActiveRef.current = active;

  const storeNow = useSyncExternalStore(
    active ? subscribe : noopSubscribe,
    active ? getSnapshot : getNullSnapshot,
    getNullSnapshot,
  );
  return storeNow ?? mountNowRef.current;
}
