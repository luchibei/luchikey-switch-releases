import { useRef, useSyncExternalStore } from "react";
import {
  isWindowVisible,
  subscribeWindowVisibility,
} from "@/lib/windowActivity";

const TICK_MS = 30_000;

interface SharedClockSnapshot {
  version: number;
  now: number;
}

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let unsubscribeVisibility: (() => void) | null = null;
let sharedSnapshot: SharedClockSnapshot = { version: 0, now: 0 };
let nextVersion = 0;

function notify() {
  for (const listener of listeners) listener();
}

function stopTimer() {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

function publishNow() {
  nextVersion += 1;
  sharedSnapshot = { version: nextVersion, now: Date.now() };
  notify();
}

function startTimer() {
  if (!isWindowVisible()) return;
  stopTimer();
  timer = setInterval(() => {
    if (isWindowVisible()) {
      publishNow();
    }
  }, TICK_MS);
}

function handleVisibilityChange(visible: boolean) {
  if (visible) {
    publishNow();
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
    unsubscribeVisibility = subscribeWindowVisibility(handleVisibilityChange);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopTimer();
      unsubscribeVisibility?.();
      unsubscribeVisibility = null;
    }
  };
}

function noopSubscribe(): () => void {
  return () => {};
}

function getSnapshot(): SharedClockSnapshot {
  return sharedSnapshot;
}

function getNullSnapshot(): null {
  return null;
}

/**
 * 全仓共用的单一 30 秒时钟：用于刷新「x 分钟前」和重置倒计时。
 * 无论同时挂载多少张额度卡，仅维护 1 个 `setInterval(30s)` 与 1 个窗口可见性订阅；
 * 窗口隐藏或最小化到托盘时暂停定时器，回到可见态立即补刷并重启周期，全部卸载后自动释放。
 */
export function useNow(active: boolean): number {
  const isActive = Boolean(active);
  const mountNowRef = useRef<number | null>(null);
  const baselineVersionRef = useRef<number>(0);
  const prevActiveRef = useRef<boolean>(isActive);

  if (isActive && (mountNowRef.current === null || !prevActiveRef.current)) {
    mountNowRef.current = Date.now();
    baselineVersionRef.current = sharedSnapshot.version;
  }
  prevActiveRef.current = isActive;

  // active=true 返回非空对象，active=false 返回 null，
  // 避免在首次 tick 触发 active true->false 翻转时与初始 snapshot 撞成 Object.is(null, null) 导致 React 跳过提交。
  const snapshot = useSyncExternalStore<SharedClockSnapshot | null>(
    isActive ? subscribe : noopSubscribe,
    isActive ? getSnapshot : getNullSnapshot,
    getNullSnapshot,
  );

  if (!isActive) return Date.now();
  if (snapshot !== null && snapshot.version !== baselineVersionRef.current) {
    return snapshot.now;
  }
  return mountNowRef.current ?? Date.now();
}
