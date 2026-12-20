import { useSyncExternalStore } from "react";

/** 国际版 qoder、国内版 qodercn */
export type QoderTool = "qoder" | "qodercn";

type UpdatesByQoder = Readonly<Record<QoderTool, boolean>>;

let updatesAvailable: UpdatesByQoder = {
  qoder: false,
  qodercn: false,
};

const listeners = new Set<() => void>();

function subscribeToolUpdates(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getToolUpdatesSnapshot(): UpdatesByQoder {
  return updatesAvailable;
}

/** 由 `useToolManagement` 在状态更新时同步可升级状态，保持 App 根壳不静态依赖 80 KB 工具管理模块。 */
export function publishToolUpdatesAvailable(next: UpdatesByQoder): void {
  if (
    updatesAvailable.qoder === next.qoder &&
    updatesAvailable.qodercn === next.qodercn
  ) {
    return;
  }
  updatesAvailable = next;
  listeners.forEach((listener) => listener());
}

/** 已检查过的命令行应用里有没有可升级的（不触发检查，只读缓存）。 */
export function useToolUpdatesAvailable(
  qoderTool: QoderTool = "qoder",
): boolean {
  return useSyncExternalStore(
    subscribeToolUpdates,
    getToolUpdatesSnapshot,
    getToolUpdatesSnapshot,
  )[qoderTool];
}
