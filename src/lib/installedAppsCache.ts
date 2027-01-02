import { APP_IDS } from "@/config/appSpecs";
import type { AppId } from "@/lib/api";
import { writeLocalCache } from "@/lib/localCache";

const INSTALLED_APPS_CACHE_KEY = "installed-apps";
export const INSTALLED_APPS_STORAGE_KEY = `cc-switch-cache:${INSTALLED_APPS_CACHE_KEY}`;

const installedAppsListeners = new Set<() => void>();
let lastRawInstalledCache: string | null = null;
let lastParsedInstalledCache: Partial<Record<AppId, boolean>> | undefined;

export function getInstalledAppsCacheSnapshot():
  | Partial<Record<AppId, boolean>>
  | undefined {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(INSTALLED_APPS_STORAGE_KEY);
  } catch {
    raw = null;
  }
  if (raw === lastRawInstalledCache) {
    return lastParsedInstalledCache;
  }
  lastRawInstalledCache = raw;
  if (!raw) {
    lastParsedInstalledCache = undefined;
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    lastParsedInstalledCache =
      parsed && typeof parsed === "object"
        ? (parsed as Partial<Record<AppId, boolean>>)
        : undefined;
  } catch {
    lastParsedInstalledCache = undefined;
  }
  return lastParsedInstalledCache;
}

export function subscribeInstalledAppsCache(listener: () => void): () => void {
  installedAppsListeners.add(listener);
  return () => {
    installedAppsListeners.delete(listener);
  };
}

/** 缓存最近一次完整解析到的应用安装状态，供冷启动首屏对齐「应用」页顺序并通知已挂载订阅方。 */
export function writeInstalledAppsCache(
  installedByApp: Partial<Record<AppId, boolean>>,
): void {
  const normalized: Partial<Record<AppId, boolean>> = {};
  for (const app of APP_IDS) {
    const value = installedByApp[app];
    if (typeof value === "boolean") {
      normalized[app] = value;
    }
  }
  const serialized = JSON.stringify(normalized);
  let currentRaw: string | null = null;
  try {
    currentRaw = localStorage.getItem(INSTALLED_APPS_STORAGE_KEY);
  } catch {
    currentRaw = null;
  }
  if (currentRaw === serialized) {
    return;
  }
  writeLocalCache(INSTALLED_APPS_CACHE_KEY, normalized);
  lastRawInstalledCache = serialized;
  lastParsedInstalledCache = normalized;
  installedAppsListeners.forEach((listener) => listener());
}
