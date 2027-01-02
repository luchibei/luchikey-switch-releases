import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import i18n from "i18next";
import { listen } from "@tauri-apps/api/event";
import { EDITION } from "../config/editionCore";
import type {
  DownloadProgress,
  ReadyUpdate,
  UpdateConfirmInstallPayload,
  UpdateInfo,
} from "../lib/updater";
import {
  UPDATE_CONFIRM_INSTALL_EVENT,
  UPDATE_DOWNLOAD_PROGRESS_EVENT,
  UPDATE_READY_EVENT,
  checkForUpdate,
} from "../lib/updater";
import { settingsApi } from "../lib/api/settings";
import { reportFrontendError } from "../lib/frontendLogger";
import { extractErrorMessage } from "../utils/errorUtils";
import { notifyBackgroundTaskFailed } from "../lib/backgroundTaskNotice";
import { toast } from "../lib/toast";
import {
  createDrainProgressStore,
  UPDATE_DRAIN_PROGRESS_EVENT,
  UpdateDrainProgressStoreContext,
  useUpdateDrainProgress as useUpdateDrainProgressFromStore,
  type UpdateDrainProgress,
} from "./updateDrainStore";

export { UPDATE_DRAIN_PROGRESS_EVENT, type UpdateDrainProgress };

interface UpdateContextValue {
  // 更新状态
  hasUpdate: boolean;
  updateInfo: UpdateInfo | null;
  isChecking: boolean;
  error: string | null;

  // 提示状态
  isDismissed: boolean;
  dismissUpdate: () => void;

  // 操作方法
  checkUpdate: () => Promise<boolean>;
  resetDismiss: () => void;
  clearUpdate: () => void;

  // 自动更新（下载状态在后端，主窗口重建后从后端取回）
  /** 后台已下好、等确认安装的版本 */
  readyUpdate: ReadyUpdate | null;
  /** 这台机器能不能自动安装（便携版、Linux 非 AppImage 不行） */
  autoUpdateSupported: boolean;
  /** 不支持应用内自更新时的细分原因码（例如 macOS `mounted_dmg_volume` / `app_translocation`） */
  selfInstallBlockReason?: string | null;
  /** 有应用在用路由服务（重启会切断进行中的请求），随 refreshAutoUpdate 更新 */
  routingInUse: boolean;
  /** 当前本地代理及 WS 活跃连接数（独立 Context 下发；保留可选字段兼容测试 mock） */
  activeConnections?: number;
  /** 原生托盘检测到活跃连接时请求主窗二次确认的待处理载荷 */
  pendingConfirmInstall: UpdateConfirmInstallPayload | null;
  /** 关闭由托盘事件触发的二次确认弹窗 */
  dismissConfirmInstall: () => void;
  /** 后台正在下载新版本 */
  autoUpdateDownloading: boolean;
  /** 用户触发的安装流程进行中（AutoUpdatePrompt 与关于页共享，避免并发重入） */
  isInstalling: boolean;
  setIsInstalling: (installing: boolean) => void;
  /** 当前安装包的下载字节进度（独立 Context 下发；保留可选字段兼容测试 mock） */
  downloadProgress?: DownloadProgress | null;
  clearDownloadProgress: () => void;
  /** 等待活跃请求排空的实时进度（独立 Context 下发；保留可选字段兼容测试 mock） */
  drainProgress?: UpdateDrainProgress | null;
  clearDrainProgress?: () => void;
  /** 重新向后端要一次自动更新状态（开关改动后调用） */
  refreshAutoUpdate: () => Promise<void>;
  /** 立刻在后台检查并下载（开关打开时调用）；默认 silent=true 失败不弹红字 toast */
  startAutoDownload: (options?: { silent?: boolean }) => Promise<void>;
}

const DISMISSED_VERSION_KEY = "ccswitch:update:dismissedVersion";
const DISMISSED_AT_KEY = "ccswitch:update:dismissedAt";
const LEGACY_PROMPT_DISMISSED_KEY =
  "ccswitch:autoUpdate:promptDismissedVersion";

/** 「稍后」安静多久：过了这段时间，同一个版本再提醒一次 */
export const DISMISS_FOR_MS = 24 * 60 * 60_000;
/** 距上次查成功多久后再查一次（应用常常开着几天不重启） */
export const RECHECK_AFTER_MS = 4 * 60 * 60_000;
/** 多久看一眼该不该再查；没查成的也按这个节奏重试 */
export const RECHECK_TICK_MS = 15 * 60_000;
const RECHECK_RETRY_MS = 10 * 60_000;

/** 用绝对值：系统时间被往回调过时，不能让「还没到点」一直成立 */
const elapsedMs = (since: number) => Math.abs(Date.now() - since);

function readUnifiedDismissedVersion(): string | null {
  try {
    const unified = localStorage.getItem(DISMISSED_VERSION_KEY);
    if (unified) return unified;
    const legacy = localStorage.getItem(LEGACY_PROMPT_DISMISSED_KEY);
    if (legacy) {
      localStorage.setItem(DISMISSED_VERSION_KEY, legacy);
      localStorage.removeItem(LEGACY_PROMPT_DISMISSED_KEY);
      return legacy;
    }
    return null;
  } catch {
    return null;
  }
}

function isVersionDismissed(version: string): boolean {
  if (readUnifiedDismissedVersion() !== version) return false;
  try {
    const at = Number(localStorage.getItem(DISMISSED_AT_KEY));
    if (at > 0) return elapsedMs(at) < DISMISS_FOR_MS;
    // 旧版本只记了版本号、没记时间：从现在起算
    localStorage.setItem(DISMISSED_AT_KEY, String(Date.now()));
  } catch {
    // 存储不可用时按已收起处理
  }
  return true;
}

interface DownloadProgressStore {
  getSnapshot: () => DownloadProgress | null;
  set: (next: DownloadProgress | null) => void;
  subscribe: (listener: () => void) => () => void;
}

function createDownloadProgressStore(): DownloadProgressStore {
  let current: DownloadProgress | null = null;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => current,
    set: (next) => {
      if (current === next) return;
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

interface ActiveConnectionsStore {
  getSnapshot: () => number;
  set: (next: number) => void;
  subscribe: (listener: () => void) => () => void;
}

function createActiveConnectionsStore(): ActiveConnectionsStore {
  let current = 0;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => current,
    set: (next) => {
      const normalized = Number.isFinite(next) ? Math.max(0, next) : 0;
      if (current === normalized) return;
      current = normalized;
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
const GET_NULL_PROGRESS = () => null;
const GET_ZERO_CONNECTIONS = () => 0;

const UpdateContext = createContext<UpdateContextValue | undefined>(undefined);
const UpdateDownloadProgressStoreContext = createContext<
  DownloadProgressStore | undefined
>(undefined);
const UpdateActiveConnectionsStoreContext = createContext<
  ActiveConnectionsStore | undefined
>(undefined);

export function UpdateProvider({
  children,
  enabled = EDITION.selfUpdateEnabled,
}: {
  children: React.ReactNode;
  enabled?: boolean;
}) {
  const [hasUpdate, setHasUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDismissed, setIsDismissed] = useState(false);

  const [readyUpdate, setReadyUpdate] = useState<ReadyUpdate | null>(null);
  const [autoUpdateSupported, setAutoUpdateSupported] = useState(false);
  const [selfInstallBlockReason, setSelfInstallBlockReason] = useState<
    string | null
  >(null);
  const [routingInUse, setRoutingInUse] = useState(false);
  const [pendingConfirmInstall, setPendingConfirmInstall] =
    useState<UpdateConfirmInstallPayload | null>(null);
  const [autoUpdateEnabled, setAutoUpdateEnabled] = useState(false);
  const [backendDownloading, setBackendDownloading] = useState(false);
  const [downloadRequested, setDownloadRequested] = useState(false);
  const [isInstalling, setIsInstallingState] = useState(false);
  const isInstallingRef = useRef(false);
  // 下载进度、排空倒计时与活跃连接数放入独立外部 store：高频进度与 1s/5s 抖动不再触发 App 根树重渲染
  const progressStore = useMemo(() => createDownloadProgressStore(), []);
  const activeConnectionsStore = useMemo(
    () => createActiveConnectionsStore(),
    [],
  );
  const drainProgressStore = useMemo(() => createDrainProgressStore(), []);
  const setIsInstalling = useCallback(
    (installing: boolean) => {
      isInstallingRef.current = installing;
      setIsInstallingState(installing);
      if (!installing) {
        drainProgressStore.set(null);
      }
    },
    [drainProgressStore],
  );

  const effectiveVersion =
    updateInfo?.availableVersion ?? readyUpdate?.version ?? null;

  // 从 localStorage 读取已关闭的版本（updateInfo 与 readyUpdate 共享同一版本键）
  useEffect(() => {
    if (!effectiveVersion) return;
    setIsDismissed(isVersionDismissed(effectiveVersion));
  }, [effectiveVersion]);

  const clearDownloadProgress = useCallback(() => {
    progressStore.set(null);
  }, [progressStore]);

  const clearDrainProgress = useCallback(() => {
    drainProgressStore.set(null);
  }, [drainProgressStore]);

  const refreshAutoUpdate = useCallback(async () => {
    if (!enabled) return;
    try {
      const status = await settingsApi.getAutoUpdateStatus();
      setAutoUpdateSupported(status.supported);
      setSelfInstallBlockReason(status.selfInstallBlockReason ?? null);
      setAutoUpdateEnabled(status.enabled);
      setBackendDownloading(status.downloading);
      setReadyUpdate((prev) => {
        const next = status.ready;
        if (
          prev?.version === next?.version &&
          (prev?.notes ?? null) === (next?.notes ?? null)
        ) {
          return prev;
        }
        return next;
      });
      setRoutingInUse(status.routingInUse);
      activeConnectionsStore.set(
        typeof status.activeConnections === "number" &&
          Number.isFinite(status.activeConnections)
          ? Math.max(0, status.activeConnections)
          : 0,
      );
      if (!status.downloading && !isInstallingRef.current) {
        progressStore.set(null);
      }
    } catch (err) {
      reportFrontendError("读取自动更新状态失败:", err);
    }
  }, [enabled, progressStore, activeConnectionsStore]);

  const downloadInFlightRef = useRef(false);
  const startAutoDownload = useCallback(
    async ({ silent = true }: { silent?: boolean } = {}) => {
      if (!enabled || downloadInFlightRef.current) return;
      downloadInFlightRef.current = true;
      setDownloadRequested(true);
      try {
        await settingsApi.downloadAppUpdate();
      } catch (err) {
        reportFrontendError("后台下载更新失败:", err);
        const msg = extractErrorMessage(err) || String(err);
        setError(msg);
        if (!silent) {
          toast.error(i18n.t("autoUpdate.downloadFailed"), {
            description: msg || undefined,
            closeButton: true,
          });
        }
      } finally {
        downloadInFlightRef.current = false;
        setDownloadRequested(false);
        // 后台循环可能正好也在下（这次调用会立即返回），以后端的下载状态为准
        await refreshAutoUpdate();
      }
    },
    [enabled, refreshAutoUpdate],
  );

  const dismissConfirmInstall = useCallback(() => {
    setPendingConfirmInstall(null);
  }, []);

  // 后台下载在后端进行：挂载时取一次（轻量模式下主窗口会重建），之后听下载完成与进度事件
  useEffect(() => {
    if (!enabled) return;
    void refreshAutoUpdate();
    let unlistenReady: (() => void) | undefined;
    let unlistenProgress: (() => void) | undefined;
    let unlistenConfirmInstall: (() => void) | undefined;
    let unlistenDrainProgress: (() => void) | undefined;
    let disposed = false;
    // 载荷为 null：下好的版本被撤回，提示收起并同步清掉旧更新状态
    listen<ReadyUpdate | null>(UPDATE_READY_EVENT, (event) => {
      const next = event.payload ?? null;
      setReadyUpdate((prev) => {
        if (
          prev?.version === next?.version &&
          (prev?.notes ?? null) === (next?.notes ?? null)
        ) {
          return prev;
        }
        return next;
      });
      setBackendDownloading(false);
      if (!isInstallingRef.current) {
        progressStore.set(null);
      }
      if (!next) {
        setHasUpdate(false);
        setUpdateInfo(null);
        setIsDismissed(false);
        setPendingConfirmInstall(null);
      }
    })
      .then((fn) => {
        if (disposed) fn();
        else unlistenReady = fn;
      })
      .catch((err) => reportFrontendError("监听自动更新事件失败:", err));

    listen<DownloadProgress>(UPDATE_DOWNLOAD_PROGRESS_EVENT, (event) => {
      if (event.payload) {
        setBackendDownloading(true);
        progressStore.set(event.payload);
      }
    })
      .then((fn) => {
        if (disposed) fn();
        else unlistenProgress = fn;
      })
      .catch((err) => reportFrontendError("监听下载进度事件失败:", err));

    listen<UpdateConfirmInstallPayload>(
      UPDATE_CONFIRM_INSTALL_EVENT,
      (event) => {
        const count =
          typeof event.payload?.activeConnections === "number" &&
          Number.isFinite(event.payload.activeConnections)
            ? Math.max(1, event.payload.activeConnections)
            : 1;
        activeConnectionsStore.set(count);
        setPendingConfirmInstall({ activeConnections: count });
        void refreshAutoUpdate();
      },
    )
      .then((fn) => {
        if (disposed) fn();
        else unlistenConfirmInstall = fn;
      })
      .catch((err) => reportFrontendError("监听托盘更新确认事件失败:", err));

    listen<UpdateDrainProgress>(UPDATE_DRAIN_PROGRESS_EVENT, (event) => {
      const payload = event.payload;
      if (!payload || typeof payload !== "object") return;
      const activeRequests =
        typeof payload.activeRequests === "number" &&
        Number.isFinite(payload.activeRequests)
          ? Math.max(0, Math.floor(payload.activeRequests))
          : 0;
      const elapsedSecs =
        typeof payload.elapsedSecs === "number" &&
        Number.isFinite(payload.elapsedSecs)
          ? Math.max(0, Math.floor(payload.elapsedSecs))
          : 0;
      const timeoutSecs =
        typeof payload.timeoutSecs === "number" &&
        Number.isFinite(payload.timeoutSecs)
          ? Math.max(0, Math.floor(payload.timeoutSecs))
          : 0;
      activeConnectionsStore.set(activeRequests);
      drainProgressStore.set({ activeRequests, elapsedSecs, timeoutSecs });
    })
      .then((fn) => {
        if (disposed) fn();
        else unlistenDrainProgress = fn;
      })
      .catch((err) => reportFrontendError("监听更新排空进度事件失败:", err));

    return () => {
      disposed = true;
      unlistenReady?.();
      unlistenProgress?.();
      unlistenConfirmInstall?.();
      unlistenDrainProgress?.();
    };
  }, [
    enabled,
    refreshAutoUpdate,
    progressStore,
    activeConnectionsStore,
    drainProgressStore,
  ]);

  const isCheckingRef = useRef(false);
  const lastCheckOkAtRef = useRef(0);
  const lastCheckTryAtRef = useRef(Date.now());

  // silent：运行中的定时补查，没查成不打扰用户，也不动关于页上的错误
  const runCheck = useCallback(
    async (silent: boolean) => {
      if (!enabled) return false;
      if (isCheckingRef.current) return false;
      isCheckingRef.current = true;
      lastCheckTryAtRef.current = Date.now();
      setIsChecking(true);
      if (!silent) setError(null);

      try {
        const result = await checkForUpdate();
        lastCheckOkAtRef.current = Date.now();

        if (result.status === "available") {
          setHasUpdate(true);
          setUpdateInfo(result.info);

          // 检查是否已经关闭过这个版本的提醒
          setIsDismissed(isVersionDismissed(result.info.availableVersion));
          return true; // 有更新
        } else {
          setHasUpdate(false);
          setUpdateInfo(null);
          setIsDismissed(false);
          return false; // 已是最新
        }
      } catch (err) {
        reportFrontendError("检查更新失败:", err);
        if (!silent) {
          setError(
            extractErrorMessage(err) ||
              i18n.t("settings.checkUpdateFailed", {
                defaultValue: "检查更新失败，请稍后重试。",
              }),
          );
        }
        // 保留此前已识别到的 updateInfo / readyUpdate 状态，避免离线重查导致状态撕裂
        throw err; // 抛出错误让调用方处理
      } finally {
        setIsChecking(false);
        isCheckingRef.current = false;
      }
    },
    [enabled],
  );
  const checkUpdate = useCallback(() => runCheck(false), [runCheck]);

  // 后台下好了新版本，但启动时那次检查没看到（应用开着期间才发版）：补查一次，
  // 让更新说明跟上。每个下好的版本只补查一次：安装提示每 5 秒轮询一次状态，
  // 离线时补查会一直失败，不能跟着轮询反复联网。
  const readyVersion = readyUpdate?.version;
  const recheckedVersionRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      enabled &&
      readyVersion &&
      updateInfo?.availableVersion !== readyVersion &&
      recheckedVersionRef.current !== readyVersion
    ) {
      recheckedVersionRef.current = readyVersion;
      checkUpdate().catch((err) =>
        notifyBackgroundTaskFailed("updateCheck", err),
      );
    }
  }, [enabled, readyVersion, updateInfo?.availableVersion, checkUpdate]);

  // 启动检查发现了新版本、开关开着：马上让后端下载。后端自己的循环要等启动 60 秒后才查，
  // 这段时间关于页只有「更新到 vX」，看上去像开关没生效。每个版本只主动触发一次，
  // 下载失败交给后台循环重试，不跟着重渲染反复联网。
  // 开发构建不主动下（和后端循环一样）：dev 与正式版共用 settings.json，dev 二进制也装不了。
  const availableVersion = updateInfo?.availableVersion;
  const kickedVersionRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      enabled &&
      !import.meta.env.DEV &&
      availableVersion &&
      autoUpdateEnabled &&
      autoUpdateSupported &&
      !readyVersion &&
      !backendDownloading &&
      kickedVersionRef.current !== availableVersion
    ) {
      kickedVersionRef.current = availableVersion;
      void startAutoDownload();
    }
  }, [
    enabled,
    availableVersion,
    autoUpdateEnabled,
    autoUpdateSupported,
    readyVersion,
    backendDownloading,
    startAutoDownload,
  ]);

  const dismissUpdate = useCallback(() => {
    setIsDismissed(true);
    if (effectiveVersion) {
      try {
        localStorage.setItem(DISMISSED_VERSION_KEY, effectiveVersion);
        localStorage.setItem(DISMISSED_AT_KEY, String(Date.now()));
        localStorage.removeItem(LEGACY_PROMPT_DISMISSED_KEY);
      } catch {
        // 写不进存储时仅在当前会话保持收起
      }
    }
  }, [effectiveVersion]);

  const resetDismiss = useCallback(() => {
    setIsDismissed(false);
    try {
      localStorage.removeItem(DISMISSED_VERSION_KEY);
      localStorage.removeItem(DISMISSED_AT_KEY);
      localStorage.removeItem(LEGACY_PROMPT_DISMISSED_KEY);
    } catch {
      // 忽略存储异常
    }
  }, []);

  const clearUpdate = useCallback(() => {
    setHasUpdate(false);
    setUpdateInfo(null);
    setError(null);
    setIsDismissed(false);
    setReadyUpdate(null);
    progressStore.set(null);
    drainProgressStore.set(null);
  }, [progressStore, drainProgressStore]);

  // 应用启动时自动检查更新
  useEffect(() => {
    if (!enabled) return;
    // 延迟1秒后检查，避免影响启动体验
    const timer = setTimeout(() => {
      if (isCheckingRef.current || lastCheckOkAtRef.current > 0) return;
      checkUpdate().catch((err) =>
        notifyBackgroundTaskFailed("updateCheck", err),
      );
    }, 1000);

    return () => clearTimeout(timer);
  }, [enabled, checkUpdate]);

  // 应用常常开着几天不重启，只在启动时查一次就永远不知道有新版：隔几小时补查一次，
  // 窗口回到前台（含电脑睡醒）时也看一眼。收起满一天的提示也在这里重新露出来。
  const recheckStateRef = useRef({ isInstalling, effectiveVersion });
  recheckStateRef.current = { isInstalling, effectiveVersion };
  useEffect(() => {
    if (!enabled) return;
    const recheck = () => {
      if (document.hidden) return;
      const now = recheckStateRef.current;
      if (now.isInstalling) return;
      // 只在记录明说「满一天了」时重新露出；存储写不进时没有记录，本次会话保持收起
      const version = now.effectiveVersion;
      if (
        version &&
        readUnifiedDismissedVersion() === version &&
        !isVersionDismissed(version)
      ) {
        setIsDismissed(false);
      }
      if (
        elapsedMs(lastCheckOkAtRef.current) < RECHECK_AFTER_MS ||
        elapsedMs(lastCheckTryAtRef.current) < RECHECK_RETRY_MS
      ) {
        return;
      }
      runCheck(true).catch(() => {});
    };
    document.addEventListener("visibilitychange", recheck);
    const timer = setInterval(recheck, RECHECK_TICK_MS);
    return () => {
      document.removeEventListener("visibilitychange", recheck);
      clearInterval(timer);
    };
  }, [enabled, runCheck]);

  // 后端手里有下好的包，就算有更新：离线、或主窗口重建后联网检查还没成功，
  // 侧栏红点和关于页的安装按钮也要在（安装命令离线时会直接装缓存的包）
  const effectiveUpdateInfo = useMemo<UpdateInfo | null>(
    () =>
      updateInfo ??
      (readyUpdate
        ? {
            currentVersion: "",
            availableVersion: readyUpdate.version,
            notes: readyUpdate.notes ?? undefined,
          }
        : null),
    [updateInfo, readyUpdate],
  );

  const autoUpdateDownloading = downloadRequested || backendDownloading;
  const effectiveHasUpdate = hasUpdate || !!readyUpdate;

  const value = useMemo<UpdateContextValue>(
    () => ({
      hasUpdate: effectiveHasUpdate,
      updateInfo: effectiveUpdateInfo,
      isChecking,
      error,
      isDismissed,
      dismissUpdate,
      checkUpdate,
      resetDismiss,
      clearUpdate,
      readyUpdate,
      autoUpdateSupported,
      selfInstallBlockReason,
      routingInUse,
      pendingConfirmInstall,
      dismissConfirmInstall,
      autoUpdateDownloading,
      isInstalling,
      setIsInstalling,
      downloadProgress: null,
      clearDownloadProgress,
      drainProgress: null,
      clearDrainProgress,
      refreshAutoUpdate,
      startAutoDownload,
    }),
    [
      effectiveHasUpdate,
      effectiveUpdateInfo,
      isChecking,
      error,
      isDismissed,
      dismissUpdate,
      checkUpdate,
      resetDismiss,
      clearUpdate,
      readyUpdate,
      autoUpdateSupported,
      selfInstallBlockReason,
      routingInUse,
      pendingConfirmInstall,
      dismissConfirmInstall,
      autoUpdateDownloading,
      isInstalling,
      setIsInstalling,
      clearDownloadProgress,
      clearDrainProgress,
      refreshAutoUpdate,
      startAutoDownload,
    ],
  );

  return (
    <UpdateContext.Provider value={value}>
      <UpdateDownloadProgressStoreContext.Provider value={progressStore}>
        <UpdateActiveConnectionsStoreContext.Provider
          value={activeConnectionsStore}
        >
          <UpdateDrainProgressStoreContext.Provider value={drainProgressStore}>
            {children}
          </UpdateDrainProgressStoreContext.Provider>
        </UpdateActiveConnectionsStoreContext.Provider>
      </UpdateDownloadProgressStoreContext.Provider>
    </UpdateContext.Provider>
  );
}

/** 仅消费等待活跃请求排空的 1s 倒计时进度，避免更新排空期间带动整个外壳重渲染。 */
export function useUpdateDrainProgress(): UpdateDrainProgress | null {
  const storeValue = useUpdateDrainProgressFromStore();
  const optionalUpdate = useContext(UpdateContext);
  return storeValue ?? optionalUpdate?.drainProgress ?? null;
}

/** 仅消费安装包字节下载进度，避免下载期间带动整个外壳重渲染。 */
export function useUpdateDownloadProgress(): DownloadProgress | null {
  const store = useContext(UpdateDownloadProgressStoreContext);
  const optionalUpdate = useContext(UpdateContext);
  const storeValue = useSyncExternalStore(
    store ? store.subscribe : NOOP_SUBSCRIBE,
    store ? store.getSnapshot : GET_NULL_PROGRESS,
    store ? store.getSnapshot : GET_NULL_PROGRESS,
  );
  return store ? storeValue : (optionalUpdate?.downloadProgress ?? null);
}

/** 仅消费本地代理与 WS 活跃连接数，避免 5s 状态轮询扇出重渲染 App 根树。 */
export function useUpdateActiveConnections(): number {
  const store = useContext(UpdateActiveConnectionsStoreContext);
  const optionalUpdate = useContext(UpdateContext);
  const storeValue = useSyncExternalStore(
    store ? store.subscribe : NOOP_SUBSCRIBE,
    store ? store.getSnapshot : GET_ZERO_CONNECTIONS,
    store ? store.getSnapshot : GET_ZERO_CONNECTIONS,
  );
  if (store) return storeValue;
  const fallback = optionalUpdate?.activeConnections;
  return typeof fallback === "number" && Number.isFinite(fallback)
    ? Math.max(0, fallback)
    : 0;
}

export function useOptionalUpdate(): UpdateContextValue | undefined {
  return useContext(UpdateContext);
}

export function useUpdate() {
  const context = useContext(UpdateContext);
  if (!context) {
    throw new Error("useUpdate must be used within UpdateProvider");
  }
  return context;
}
