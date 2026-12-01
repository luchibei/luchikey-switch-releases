import { getVersion } from "@tauri-apps/api/app";
import { EDITION } from "@/config/edition";
import { settingsApi } from "./api/settings";

export type UpdateChannel = "stable" | "beta";

export interface UpdateInfo {
  currentVersion: string;
  availableVersion: string;
  notes?: string;
  pubDate?: string;
}

/** 自动更新在后台下好、等用户确认安装的版本（后端 `app_update::ReadyUpdate`）。 */
export interface ReadyUpdate {
  version: string;
  notes?: string | null;
}

/** 后端 `app_update::UpdateDownloadProgress`。 */
export interface DownloadProgress {
  downloaded: number;
  total?: number | null;
}

/** 后端 `app_update::AutoUpdateStatus`。 */
export interface AutoUpdateStatus {
  /** 这台机器能不能自动安装（便携版、Linux 非 AppImage 不行） */
  supported: boolean;
  /** 自动下载开关是否打开 */
  enabled: boolean;
  downloading: boolean;
  ready: ReadyUpdate | null;
  /** 有应用在用路由服务：重启会切断进行中的请求 */
  routingInUse: boolean;
}

/** 待安装版本变了的事件，载荷是 {@link ReadyUpdate}；null 表示下好的版本被撤回 */
export const UPDATE_READY_EVENT = "app-update-ready";
/** 应用更新下载进度事件 */
export const UPDATE_DOWNLOAD_PROGRESS_EVENT = "update-download-progress";

export interface CheckOptions {
  timeout?: number;
  channel?: UpdateChannel;
}

export function formatDownloadProgress(
  progress?: DownloadProgress | null,
): string | null {
  if (!progress || progress.downloaded <= 0) return null;
  if (progress.total && progress.total > 0) {
    const pct = Math.min(
      100,
      Math.round((progress.downloaded / progress.total) * 100),
    );
    return `${pct}%`;
  }
  return `${(progress.downloaded / 1048576).toFixed(1)} MB`;
}

export async function getCurrentVersion(): Promise<string> {
  try {
    return await getVersion();
  } catch {
    return "";
  }
}

const DEFAULT_CHECK_TIMEOUT_MS = 30_000;

export async function checkForUpdate(
  opts: CheckOptions = {},
): Promise<
  { status: "up-to-date" } | { status: "available"; info: UpdateInfo }
> {
  // LuchiKey 版不走上游的更新通道（那边的安装包是 CC Switch）：一律按「已是最新」回答，
  // 新版本从官网获取（关于页有入口）。
  if (!EDITION.selfUpdateEnabled) {
    return { status: "up-to-date" };
  }

  const timeoutMs = opts.timeout ?? DEFAULT_CHECK_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const checkPromise = Promise.all([
    getCurrentVersion(),
    settingsApi.checkAppUpdateDetails(),
  ]);

  const [currentVersion, update] = await (timeoutMs > 0
    ? Promise.race([
        checkPromise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`Update check timed out after ${timeoutMs}ms`));
          }, timeoutMs);
        }),
      ]).finally(() => {
        if (timer !== undefined) clearTimeout(timer);
      })
    : checkPromise);

  if (!update) {
    return { status: "up-to-date" };
  }

  const info: UpdateInfo = {
    currentVersion,
    availableVersion: update.version,
    notes: update.notes ?? undefined,
    pubDate: update.pubDate ?? undefined,
  };

  return { status: "available", info };
}
