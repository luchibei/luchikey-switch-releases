import { createContext, useContext, useSyncExternalStore } from "react";

/** 后端在等待活跃请求排空期间推送的实时进度事件（与 `control_update_drain` 契约一致） */
export const UPDATE_DRAIN_PROGRESS_EVENT = "update-drain-progress";

export interface UpdateDrainProgress {
  activeRequests: number;
  elapsedSecs: number;
  timeoutSecs: number;
}

export interface DrainProgressStore {
  getSnapshot: () => UpdateDrainProgress | null;
  set: (next: UpdateDrainProgress | null) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createDrainProgressStore(): DrainProgressStore {
  let current: UpdateDrainProgress | null = null;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => current,
    set: (next) => {
      if (
        current === next ||
        (current !== null &&
          next !== null &&
          current.activeRequests === next.activeRequests &&
          current.elapsedSecs === next.elapsedSecs &&
          current.timeoutSecs === next.timeoutSecs)
      ) {
        return;
      }
      current = next;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const NOOP_SUBSCRIBE = () => () => {};
const GET_NULL_DRAIN = () => null;

export const UpdateDrainProgressStoreContext = createContext<
  DrainProgressStore | undefined
>(undefined);

/** 仅消费等待活跃请求排空的 1s 倒计时进度，避免更新排空期间带动整个外壳重渲染。 */
export function useUpdateDrainProgress(): UpdateDrainProgress | null {
  const store = useContext(UpdateDrainProgressStoreContext);
  return useSyncExternalStore(
    store ? store.subscribe : NOOP_SUBSCRIBE,
    store ? store.getSnapshot : GET_NULL_DRAIN,
    store ? store.getSnapshot : GET_NULL_DRAIN,
  );
}
