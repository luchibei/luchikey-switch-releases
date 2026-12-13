import { useCallback, useEffect, useRef, useState } from "react";
import { EDITION, mapEditionUrlForHost } from "@/config/edition";
import { relayAccountApi } from "@/lib/api/relayAccount";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { exit } from "@tauri-apps/plugin-process";
import {
  Database,
  Download,
  RefreshCw,
  ExternalLink,
  FolderOpen,
  Loader2,
  AlertTriangle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { WindowControls } from "@/components/shell/WindowControls";
import { isWindows } from "@/lib/platform";
import { toast } from "@/lib/toast";
import { extractErrorMessage } from "@/utils/errorUtils";

// LuchiKey 版：新版本从自己的入口获取，不指向上游的 Releases
const RELEASES_URL = EDITION.downloadUrl;

interface DatabaseUpgradeProps {
  payload: {
    path?: string;
    error?: string;
    kind?: string;
    db_version?: number;
    supported_version?: number;
  };
}

// checking: 启动时检查是否有可用更新
// upgradable: 有可用更新，升级应用即可解决
// incompatible: 已是最新版本但数据库仍过新（可能来自第三方客户端），升级无法解决
// updating: 正在下载/安装更新
// error: 升级过程出错
type Phase =
  | "checking"
  | "upgradable"
  | "incompatible"
  | "manualUpgrade"
  | "updating"
  | "error";

interface DownloadProgress {
  downloaded: number;
  total: number | null;
}

/**
 * 数据库版本过新（应用过旧）时的应用内恢复界面。
 *
 * 启动时先检查是否有可用更新：
 * - 不支持应用内自更新的版本（如 LuchiKey）→ 直接引导前往官网下载新版；
 * - 有 → 提供「升级应用」一键下载+安装+重启，并展示下载进度条；
 * - 无 → 说明当前已是最新版本但数据库仍不兼容（通常由第三方客户端或更高版本创建），
 *   升级无法解决，及时提醒用户备份后改用兼容客户端或等待官方支持。
 */
export function DatabaseUpgrade({ payload }: DatabaseUpgradeProps) {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<Phase>(() =>
    EDITION.selfUpdateEnabled ? "checking" : "manualUpgrade",
  );
  const [availableVersion, setAvailableVersion] = useState<string | null>(null);
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string>(RELEASES_URL);
  const unlistenRef = useRef<(() => void) | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    let active = true;
    relayAccountApi
      .status()
      .then((status) => {
        if (!active || !status) return;
        const origin =
          (status as { effectiveOrigin?: string; host?: string })
            .effectiveOrigin ?? status.host;
        setDownloadUrl(mapEditionUrlForHost(RELEASES_URL, origin));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const dbVersion = payload.db_version;
  const supportedVersion = payload.supported_version;

  // 启动时检查可用更新，决定 manualUpgrade / upgradable / incompatible
  useEffect(() => {
    if (!EDITION.selfUpdateEnabled) return;
    let cancelled = false;
    (async () => {
      try {
        // 数据库恢复屏不依赖 AppState，先查无状态 is_portable_mode，再检查当前安装形态是否支持应用内自更新（Linux 非 AppImage 为 false）
        const portable = await invoke<boolean>("is_portable_mode").catch(
          () => false,
        );
        if (cancelled) return;
        if (portable) {
          setPhase("manualUpgrade");
          return;
        }
        const autoInstallSupported = await invoke<boolean>(
          "is_auto_install_supported",
        ).catch(() => true);
        if (cancelled) return;
        if (!autoInstallSupported) {
          setPhase("manualUpgrade");
          return;
        }
        const version = await invoke<string | null>(
          "check_app_update_available",
        );
        if (cancelled) return;
        if (version) {
          setAvailableVersion(version);
          setPhase("upgradable");
        } else {
          setPhase("incompatible");
        }
      } catch {
        // 检查失败（如离线）：仍允许尝试升级，并在下方提供手动下载入口
        if (!cancelled) setPhase("upgradable");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      unlistenRef.current?.();
      unlistenRef.current = null;
    };
  }, []);

  const openExternalSafe = useCallback((url: string) => {
    void invoke("open_external", { url }).catch((error: unknown) => {
      console.error("[DatabaseUpgrade] open_external failed", error);
      toast.error(extractErrorMessage(error));
    });
  }, []);

  const openDownloadPage = useCallback(() => {
    void invoke("check_for_updates").catch(() => {
      openExternalSafe(downloadUrl);
    });
  }, [downloadUrl, openExternalSafe]);

  const openConfigDirSafe = useCallback(() => {
    void invoke("open_app_config_folder").catch((error: unknown) => {
      console.error("[DatabaseUpgrade] open_app_config_folder failed", error);
      toast.error(extractErrorMessage(error));
    });
  }, []);

  const startUpgrade = useCallback(async () => {
    setPhase("updating");
    setProgress(null);
    setErrorMsg(null);
    try {
      unlistenRef.current?.();
      unlistenRef.current = null;
      const unlisten = await listen<DownloadProgress>(
        "update-download-progress",
        (e) => setProgress(e.payload),
      );
      if (!mountedRef.current) {
        unlisten();
        return;
      }
      unlistenRef.current = unlisten;
      // 成功时后端会下载+安装+重启，不会返回；返回 false 表示无可用更新。
      const updating = await invoke<boolean>("install_update_and_restart");
      if (!mountedRef.current) return;
      unlistenRef.current?.();
      unlistenRef.current = null;
      if (!updating) {
        // 竞态：检查时有更新、安装时已无 → 按不兼容处理
        setPhase("incompatible");
      }
      // updating === true：应用即将重启，保持 updating 态直到进程退出。
    } catch (e) {
      if (!mountedRef.current) return;
      unlistenRef.current?.();
      unlistenRef.current = null;
      setErrorMsg(extractErrorMessage(e));
      setPhase("error");
    }
  }, []);

  const percent =
    progress && progress.total && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : null;
  const fmtMB = (n: number) => (n / 1024 / 1024).toFixed(1);

  const isIncompatible = phase === "incompatible";
  const accent = isIncompatible
    ? {
        chip: "bg-danger-soft text-danger-text",
        Icon: AlertTriangle,
      }
    : {
        chip: "bg-warning-soft text-warning-text",
        Icon: Database,
      };
  const AccentIcon = accent.Icon;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[var(--lk-window,var(--bg-app))] text-fg-1">
      {/* 无边框窗口下保留顶部可拖拽区域及 Windows 窗口控制按钮 */}
      <div
        data-tauri-drag-region="true"
        className="flex h-11 shrink-0 items-center justify-end px-3"
      >
        {isWindows() && (
          <div className="flex items-center gap-0.5">
            <WindowControls />
          </div>
        )}
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6">
        <div className="w-full max-w-lg space-y-5 rounded-[var(--lk-radius-card,18px)] border border-border/60 bg-[var(--lk-page,hsl(var(--card)))] p-7 shadow-xl">
          <div className="flex items-start gap-4">
            <div
              className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${accent.chip}`}
            >
              <AccentIcon className="h-6 w-6" />
            </div>
            <div className="space-y-1">
              <h1 className="text-lg font-semibold">
                {t("dbUpgrade.title", "数据库版本过新")}
              </h1>
              <p className="text-sm text-fg-2">
                {t(
                  "dbUpgrade.description",
                  "当前数据库由更新版本的 LuchiKey 创建，需要升级应用后才能继续使用。升级不会删除你的数据。",
                )}
              </p>
              {dbVersion != null && supportedVersion != null && (
                <p className="pt-0.5 text-xs text-fg-2 tabular-nums">
                  {t("dbUpgrade.versionInfo", {
                    db: dbVersion,
                    supported: supportedVersion,
                    defaultValue:
                      "数据库版本 v{{db}} · 应用支持 v{{supported}}",
                  })}
                </p>
              )}
            </div>
          </div>

          {/* 错误详情 / 数据库路径 */}
          <div className="selectable space-y-1 rounded-lg border border-border/50 bg-subtle p-3 text-xs text-fg-2">
            {payload.error && (
              <p className="break-words font-mono">{payload.error}</p>
            )}
            {payload.path && (
              <p className="break-all">
                {t("dbUpgrade.dbPath", "数据库文件")}：{payload.path}
              </p>
            )}
          </div>

          {phase === "checking" && (
            <p className="flex items-center gap-2 text-sm text-fg-2">
              <Loader2 className="h-4 w-4 motion-safe:animate-spin" />
              {t("dbUpgrade.checking", "正在检查可用更新…")}
            </p>
          )}

          {phase === "upgradable" && availableVersion && (
            <p className="text-sm text-fg-2">
              {t("dbUpgrade.updateAvailable", {
                version: availableVersion,
                defaultValue: "发现新版本 v{{version}}，升级后即可继续使用。",
              })}
            </p>
          )}

          {phase === "incompatible" && (
            <div className="space-y-2 rounded-lg border border-transparent bg-danger-soft p-3 text-sm text-danger-text">
              <p className="font-medium">
                {t("dbUpgrade.incompatibleTitle", "升级也无法解决")}
              </p>
              <p className="leading-relaxed">
                {t("dbUpgrade.incompatibleDescription", {
                  db: dbVersion,
                  supported: supportedVersion,
                  defaultValue:
                    "你已是最新版本，但数据库版本（v{{db}}）仍高于本应用支持的版本（v{{supported}}）。该数据库可能由第三方客户端或更高版本创建，升级当前官方应用也无法兼容。",
                })}
              </p>
            </div>
          )}

          {phase === "manualUpgrade" && (
            <div className="space-y-2 rounded-lg border border-transparent bg-warning-soft p-3 text-sm text-warning-text">
              <p className="font-medium">
                {t("dbUpgrade.manualTitle", "需要下载新版客户端")}
              </p>
              <p className="leading-relaxed">
                {t(
                  "dbUpgrade.manualDescription",
                  "当前版本不支持应用内自动更新。请前往官网下载安装最新版 LuchiKey，安装后即可继续使用你的本地数据。",
                )}
              </p>
            </div>
          )}

          {phase === "updating" && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="flex items-center gap-2 text-fg-2">
                  <Loader2 className="h-4 w-4 motion-safe:animate-spin" />
                  {percent === null
                    ? t("dbUpgrade.preparing", "正在准备更新…")
                    : t("dbUpgrade.downloading", "正在下载更新…")}
                </span>
                {percent !== null && (
                  <span className="tabular-nums text-fg-2">{percent}%</span>
                )}
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-subtle">
                <div
                  className={`h-full rounded-full bg-warning transition-all duration-200 ${
                    percent === null ? "w-1/3 motion-safe:animate-pulse" : ""
                  }`}
                  style={
                    percent === null ? undefined : { width: `${percent}%` }
                  }
                />
              </div>
              {progress && (
                <p className="text-right text-xs tabular-nums text-fg-2">
                  {fmtMB(progress.downloaded)} MB
                  {progress.total ? ` / ${fmtMB(progress.total)} MB` : ""}
                </p>
              )}
            </div>
          )}

          {phase === "error" && errorMsg && (
            <p className="rounded-lg border border-transparent bg-danger-soft p-3 text-sm text-danger-text">
              {errorMsg}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {phase === "manualUpgrade" && (
              <Button
                variant="solid"
                className="gap-2"
                onClick={openDownloadPage}
              >
                <ExternalLink className="h-4 w-4" />
                {t("dbUpgrade.openDownloadPage", "前往下载最新版")}
              </Button>
            )}

            {(phase === "upgradable" || phase === "error") && (
              <Button onClick={startUpgrade} variant="solid" className="gap-2">
                {phase === "error" ? (
                  <RefreshCw className="h-4 w-4" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                {phase === "error"
                  ? t("dbUpgrade.retry", "重试升级")
                  : t("dbUpgrade.upgradeNow", "升级应用")}
              </Button>
            )}

            {(phase === "incompatible" ||
              phase === "error" ||
              (phase === "upgradable" && availableVersion === null)) && (
              <Button
                variant="outline"
                className="gap-2"
                onClick={openDownloadPage}
              >
                <ExternalLink className="h-4 w-4" />
                {phase === "upgradable"
                  ? t("dbUpgrade.openDownloadPage", "前往下载最新版")
                  : t("dbUpgrade.openReleases", "打开发布页")}
              </Button>
            )}

            <Button
              variant="outline"
              className="gap-2"
              onClick={openConfigDirSafe}
              disabled={phase === "updating"}
            >
              <FolderOpen className="h-4 w-4" />
              {t("dbUpgrade.openConfigDir", "打开配置目录")}
            </Button>

            {(phase === "manualUpgrade" ||
              phase === "incompatible" ||
              phase === "error" ||
              (phase === "upgradable" && availableVersion === null)) && (
              <Button
                variant="ghost"
                className="gap-1.5 text-fg-2"
                onClick={() =>
                  openExternalSafe(
                    mapEditionUrlForHost(RELEASES_URL, "sub2api.luchikey.cn"),
                  )
                }
              >
                <ExternalLink className="h-3.5 w-3.5" />
                {t("dbUpgrade.openCnMirror", "国内线路 (.cn)")}
              </Button>
            )}

            <Button
              variant="ghost"
              className="ml-auto text-fg-2"
              onClick={() => void exit(0)}
              disabled={phase === "updating"}
            >
              {t("dbUpgrade.quit", "退出")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
