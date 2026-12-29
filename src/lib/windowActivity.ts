import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { focusManager } from "@tanstack/react-query";

let initialized = false;
let currentNativeVisible = true;
let lastPublishedVisible: boolean | null = null;
const windowFocusListeners = new Set<() => void>();
const windowVisibilityListeners = new Set<(visible: boolean) => void>();

function isDocumentVisible(): boolean {
  return typeof document === "undefined"
    ? true
    : document.visibilityState !== "hidden" && !document.hidden;
}

function setWindowActive(active: boolean) {
  const previous = document.documentElement.dataset.windowActive;
  if (previous === String(active)) return;
  document.documentElement.dataset.windowActive = String(active);

  if (active && previous === "false") {
    windowFocusListeners.forEach((listener) => listener());
  }
}

function setWindowVisible(visible: boolean) {
  if (lastPublishedVisible === visible) return;
  const hadPrevious = lastPublishedVisible !== null;
  lastPublishedVisible = visible;
  if (hadPrevious) {
    windowVisibilityListeners.forEach((listener) => listener(visible));
  }
}

/**
 * 返回主窗口当前是否真正可见（含原生托盘隐藏 / 最小化态）；
 * 未初始化时（如单元测试）回退到 `document.visibilityState !== "hidden"`。
 */
export function isWindowVisible(): boolean {
  if (!initialized) {
    return isDocumentVisible();
  }
  return currentNativeVisible && isDocumentVisible();
}

/**
 * 窗口可见性（含原生隐藏到托盘 / 最小化与恢复）翻转时通知调用方；
 * 未初始化时（如单元测试）回退到 `document` 的 `visibilitychange` 事件。
 */
export function subscribeWindowVisibility(
  listener: (visible: boolean) => void,
): () => void {
  windowVisibilityListeners.add(listener);
  let lastFallbackVisible = isDocumentVisible();
  const onFallbackVisibilityChange = () => {
    if (initialized) return;
    const nextVisible = isDocumentVisible();
    if (nextVisible === lastFallbackVisible) return;
    lastFallbackVisible = nextVisible;
    listener(nextVisible);
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onFallbackVisibilityChange);
  }
  return () => {
    windowVisibilityListeners.delete(listener);
    if (typeof document !== "undefined") {
      document.removeEventListener(
        "visibilitychange",
        onFallbackVisibilityChange,
      );
    }
  };
}

/**
 * 窗口从失焦或隐藏回到激活状态时通知调用方。
 * 运行时复用 initializeWindowActivity 合并后的 DOM focus 与 Tauri onFocusChanged，
 * 避免同一轮回焦重复触发；未初始化时（如单元测试）回退到原生 window focus 事件。
 */
export function subscribeWindowFocus(listener: () => void): () => void {
  windowFocusListeners.add(listener);
  const onFallbackFocus = () => {
    if (!initialized) listener();
  };
  window.addEventListener("focus", onFallbackFocus);
  return () => {
    windowFocusListeners.delete(listener);
    window.removeEventListener("focus", onFallbackFocus);
  };
}

export function initializeWindowActivity() {
  if (initialized) return;
  initialized = true;

  // Visible monitoring windows must keep refreshing while the user works in a
  // terminal. Only hidden/minimized windows pause Query; focus only drives
  // subscribeWindowFocus. Native visibility covers WebViews that remain
  // document-visible after being hidden.
  focusManager.setEventListener((handleFocus) => {
    const currentWindow = isTauri() ? getCurrentWindow() : undefined;
    let focused = document.hasFocus();
    currentNativeVisible = true;
    lastPublishedVisible = null;
    let focusRevision = 0;
    let visibilityRevision = 0;
    let disposed = false;
    const unlisteners: (() => void)[] = [];
    const update = () => {
      const visible = currentNativeVisible && isDocumentVisible();
      setWindowActive(focused && visible);
      setWindowVisible(visible);
      handleFocus(visible);
    };
    const refreshVisibility = async () => {
      if (!currentWindow || disposed) return;
      const revision = ++visibilityRevision;
      try {
        const [visible, minimized] = await Promise.all([
          currentWindow.isVisible(),
          currentWindow.isMinimized(),
        ]);
        if (disposed || visibilityRevision !== revision) return;
        currentNativeVisible = visible && !minimized;
        update();
      } catch (error) {
        console.error("Failed to read window visibility", error);
      }
    };
    const onVisibilityChange = () => {
      update();
      void refreshVisibility();
    };
    const onFocus = () => {
      focusRevision += 1;
      focused = true;
      onVisibilityChange();
    };
    const onBlur = () => {
      focusRevision += 1;
      focused = false;
      onVisibilityChange();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibilityChange);
    update();

    if (currentWindow) {
      const observe = async (register: () => Promise<() => void>) => {
        try {
          const off = await register();
          if (disposed) off();
          else unlisteners.push(off);
        } catch (error) {
          console.error("Failed to observe window activity", error);
        }
      };
      void (async () => {
        await Promise.all([
          observe(() =>
            currentWindow.onFocusChanged(({ payload }) => {
              if (disposed) return;
              focusRevision += 1;
              focused = payload;
              onVisibilityChange();
            }),
          ),
          observe(() =>
            currentWindow.onResized(() => void refreshVisibility()),
          ),
          // Closing an already-unfocused window to the tray may emit no blur
          // or resize. The backend notifies after its explicit show/hide calls.
          observe(() =>
            currentWindow.listen("main-window-visibility-changed", () => {
              void refreshVisibility();
            }),
          ),
        ]);
        if (disposed) return;
        // Register before snapshots so transitions during setup cannot be lost.
        // Visibility must not wait for the separate focus snapshot.
        void refreshVisibility();
        const revision = focusRevision;
        try {
          const active = await currentWindow.isFocused();
          if (disposed || focusRevision !== revision) return;
          focused = active;
          update();
        } catch (error) {
          console.error("Failed to read initial window focus", error);
        }
      })();
    }

    return () => {
      disposed = true;
      initialized = false;
      currentNativeVisible = true;
      lastPublishedVisible = null;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      unlisteners.forEach((off) => off());
      delete document.documentElement.dataset.windowActive;
    };
  });
}
