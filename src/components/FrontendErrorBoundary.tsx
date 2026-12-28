import React from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Download,
  Home,
  Loader2,
  RefreshCw,
  TriangleAlert,
  X,
} from "lucide-react";
import { LUCHIKEY_SHELL_ENABLED } from "@/config/editionCore";
import {
  isLanguage,
  languageFromLocale,
  normalizeLanguageTag,
} from "@/i18n/languages";
import { reportFrontendError } from "@/lib/frontendLogger";
import { VIEW_STORAGE_KEY } from "@/lib/navigation";
import { isWindows } from "@/lib/platform";

const LazyWindowControls = React.lazy(() =>
  import("@/components/shell/WindowControls").then((m) => ({
    default: m.WindowControls,
  })),
);

const PRIMARY_BTN_CLASS =
  "inline-flex h-10 w-full items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50";

const OUTLINE_BTN_CLASS =
  "inline-flex h-10 w-full items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50";

const INLINE_OUTLINE_BTN_CLASS =
  "inline-flex h-10 items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

const INLINE_PRIMARY_BTN_CLASS =
  "inline-flex h-10 items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

interface FrontendErrorBoundaryProps extends React.PropsWithChildren {
  /** 所在窗口面：托盘面板隐藏被 ACL/ipc_guard 限制的窗口控制条与诊断包导出 */
  surface?: "main" | "tray";
}

interface FrontendErrorBoundaryState {
  hasError: boolean;
  exportingBundle: boolean;
  bundleFeedback: string | null;
  bundleError: string | null;
}

type FallbackLocale = "zh" | "zh-TW" | "en";

const FALLBACK_COPY = {
  "errors.frontendCrashTitle": {
    zh: "界面遇到了问题",
    "zh-TW": "介面遇到了問題",
    en: "Something went wrong in the interface",
  },
  "luchikey.errors.crashRecoveryHint": {
    zh: "已尝试记录诊断信息。点击下方按钮将重置回首页并重新加载；如果问题持续，请在桌面端内提交工单反馈。",
    "zh-TW":
      "已嘗試記錄診斷資訊。點擊下方按鈕將重設回首頁並重新載入；如果問題持續，請在桌面端內提交工單回報。",
    en: "Diagnostic details have been logged. Reloading will reset to the home screen; if the issue persists, open a support ticket in the app.",
  },
  "errors.frontendCrashMessage": {
    zh: "已尝试将错误信息写入应用诊断日志。请重新加载界面；如果问题持续，请在提交 Issue 时附上日志。",
    "zh-TW":
      "已嘗試將錯誤資訊寫入應用程式診斷日誌。請重新載入介面；如果問題持續，請在提交 Issue 時附上日誌。",
    en: "An attempt was made to write the error to the application diagnostic log. Reload the interface, and attach the log when opening an issue if the problem continues.",
  },
  "errors.reloadInterface": {
    zh: "重新加载界面",
    "zh-TW": "重新載入介面",
    en: "Reload interface",
  },
  "common.close": {
    zh: "关闭",
    "zh-TW": "關閉",
    en: "Close",
  },
  "settings.advanced.logConfig.exportBundle": {
    zh: "导出诊断包",
    "zh-TW": "匯出診斷包",
    en: "Export diagnostic bundle",
  },
  "settings.advanced.logConfig.exportBundleSuccess": {
    zh: "诊断包已保存到：{{path}}",
    "zh-TW": "診斷包已儲存至：{{path}}",
    en: "Diagnostic bundle saved to: {{path}}",
  },
  "settings.advanced.logConfig.exportBundleFailed": {
    zh: "导出诊断包失败：{{error}}",
    "zh-TW": "匯出診斷包失敗：{{error}}",
    en: "Failed to export diagnostic bundle: {{error}}",
  },
  "luchikey.errors.pageCrashHint": {
    zh: "当前页面遇到意外错误，侧栏和其余功能仍可正常切换使用。",
    "zh-TW": "目前頁面遇到意外錯誤，側欄和其餘功能仍可正常切換使用。",
    en: "This view ran into an unexpected error. Other tabs and sidebar pages still work.",
  },
  "common.retry": {
    zh: "重试",
    "zh-TW": "重試",
    en: "Retry",
  },
  "luchikey.errors.backHome": {
    zh: "回到首页",
    "zh-TW": "回到首頁",
    en: "Go home",
  },
} as const;

type FallbackKey = keyof typeof FALLBACK_COPY;

function resolveFallbackLocale(): FallbackLocale {
  let candidate = "";
  try {
    const stored =
      typeof localStorage !== "undefined"
        ? localStorage.getItem("language")
        : null;
    if (stored && stored.trim()) {
      candidate = stored.trim();
    }
  } catch {
    // 存储不可用时退回系统语言
  }
  if (!candidate && typeof navigator !== "undefined" && navigator.language) {
    candidate = navigator.language;
  }
  const lang = isLanguage(candidate)
    ? candidate
    : languageFromLocale(normalizeLanguageTag(candidate));
  return lang === "zh" || lang === "zh-TW" ? lang : "en";
}

function interpolateFallback(
  template: string,
  options?: Record<string, unknown>,
): string {
  if (!options) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (match, key: string) => {
    const value = options[key];
    return value === undefined || value === null ? match : String(value);
  });
}

function safeTranslate(
  key: FallbackKey,
  options?: Record<string, unknown>,
): string {
  const locale = resolveFallbackLocale();
  return interpolateFallback(FALLBACK_COPY[key][locale], options);
}

export class FrontendErrorBoundary extends React.Component<
  FrontendErrorBoundaryProps,
  FrontendErrorBoundaryState
> {
  state: FrontendErrorBoundaryState = {
    hasError: false,
    exportingBundle: false,
    bundleFeedback: null,
    bundleError: null,
  };

  static getDerivedStateFromError(): Partial<FrontendErrorBoundaryState> {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    reportFrontendError(
      "react.error_boundary",
      error,
      info.componentStack ?? undefined,
    );
  }

  private handleRecoverReload = (): void => {
    if (this.props.surface !== "tray") {
      try {
        // 重载前清掉可能导致反复崩在同一个崩溃页的上次视图缓存
        localStorage.removeItem(VIEW_STORAGE_KEY);
      } catch {
        // 存储不可用时照常重载
      }
    }
    window.location.reload();
  };

  private handleCloseTray = (): void => {
    void invoke("tray_panel_hide").catch(() => {
      // 忽略关闭失败，避免崩溃兜底页再次抛错
    });
  };

  private handleExportDiagnosticBundle = async (): Promise<void> => {
    if (this.state.exportingBundle) return;
    this.setState({
      exportingBundle: true,
      bundleFeedback: null,
      bundleError: null,
    });
    try {
      const savedPath = await invoke<string | null>("export_diagnostic_bundle");
      if (!savedPath) {
        this.setState({ exportingBundle: false });
        return;
      }
      this.setState({
        exportingBundle: false,
        bundleFeedback: safeTranslate(
          "settings.advanced.logConfig.exportBundleSuccess",
          { path: savedPath },
        ),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setState({
        exportingBundle: false,
        bundleError: safeTranslate(
          "settings.advanced.logConfig.exportBundleFailed",
          { error: message },
        ),
      });
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const isTray = this.props.surface === "tray";
    const message = LUCHIKEY_SHELL_ENABLED
      ? safeTranslate("luchikey.errors.crashRecoveryHint")
      : safeTranslate("errors.frontendCrashMessage");

    return (
      <main
        className={
          isTray
            ? "relative flex min-h-screen items-center justify-center bg-[var(--lk-window,var(--bg-app))] p-3 text-fg-1"
            : "relative flex min-h-screen items-center justify-center bg-[var(--lk-window,var(--bg-app))] p-6 text-fg-1"
        }
      >
        {/* 主窗口崩溃时保留顶部可拖拽区域及 Windows 窗口控制按钮；托盘面板不渲染被 ACL 拒绝的窗口按钮 */}
        {!isTray && (
          <div
            data-tauri-drag-region="true"
            className="fixed inset-x-0 top-0 flex h-11 items-center justify-end px-3"
          >
            {isWindows() && (
              <div className="flex items-center gap-0.5">
                <React.Suspense fallback={null}>
                  <LazyWindowControls />
                </React.Suspense>
              </div>
            )}
          </div>
        )}
        <section
          role="alert"
          className={
            isTray
              ? "w-full max-w-sm space-y-4 rounded-[var(--lk-radius-card,18px)] border border-border bg-[var(--lk-page,hsl(var(--card)))] p-4 shadow-md"
              : "w-full max-w-md space-y-5 rounded-[var(--lk-radius-card,18px)] border border-border bg-[var(--lk-page,hsl(var(--card)))] p-6 shadow-md"
          }
        >
          <div className="flex items-start gap-3">
            <TriangleAlert className="mt-0.5 size-5 shrink-0 text-danger-text" />
            <div className="space-y-1.5">
              <h1 className="text-base font-semibold">
                {safeTranslate("errors.frontendCrashTitle")}
              </h1>
              <p className="text-sm leading-6 text-fg-2">{message}</p>
            </div>
          </div>
          <div className="space-y-2.5">
            <button
              type="button"
              className={PRIMARY_BTN_CLASS}
              onClick={this.handleRecoverReload}
            >
              <RefreshCw className="mr-2 size-4" />
              {safeTranslate("errors.reloadInterface")}
            </button>
            {isTray ? (
              <button
                type="button"
                className={OUTLINE_BTN_CLASS}
                onClick={this.handleCloseTray}
              >
                <X className="mr-2 size-4" />
                {safeTranslate("common.close")}
              </button>
            ) : (
              <button
                type="button"
                className={OUTLINE_BTN_CLASS}
                disabled={this.state.exportingBundle}
                onClick={() => void this.handleExportDiagnosticBundle()}
              >
                {this.state.exportingBundle ? (
                  <Loader2 className="mr-2 size-4 motion-safe:animate-spin" />
                ) : (
                  <Download className="mr-2 size-4" />
                )}
                {safeTranslate("settings.advanced.logConfig.exportBundle")}
              </button>
            )}
          </div>
          {!isTray && this.state.bundleFeedback && (
            <p className="break-all text-xs text-fg-2">
              {this.state.bundleFeedback}
            </p>
          )}
          {!isTray && this.state.bundleError && (
            <p className="break-all text-xs text-danger-text">
              {this.state.bundleError}
            </p>
          )}
        </section>
      </main>
    );
  }
}

interface PageErrorBoundaryState {
  hasError: boolean;
}

interface PageErrorBoundaryProps {
  resetKey: string;
  onGoHome?: () => void;
  children: React.ReactNode;
}

/**
 * 内容区页面级错误边界：单个子页或懒加载异常时保住外层壳与侧栏导航，
 * 切换页面或点「重试」即可恢复，不卸载窗口控制条。
 */
export class PageErrorBoundary extends React.Component<
  PageErrorBoundaryProps,
  PageErrorBoundaryState
> {
  state: PageErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): PageErrorBoundaryState {
    return { hasError: true };
  }

  componentDidUpdate(prevProps: PageErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    reportFrontendError(
      "react.page_error_boundary",
      error,
      info.componentStack ?? undefined,
    );
  }

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <section
          role="alert"
          className="w-full max-w-md space-y-4 rounded-[22px] border border-border bg-surface p-6 shadow-sm"
        >
          <div className="flex items-start gap-3">
            <TriangleAlert className="mt-0.5 size-5 shrink-0 text-danger-text" />
            <div className="space-y-1">
              <h2 className="text-base font-bold text-fg-1">
                {safeTranslate("errors.frontendCrashTitle")}
              </h2>
              <p className="text-sm leading-6 text-fg-2">
                {safeTranslate("luchikey.errors.pageCrashHint")}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={INLINE_OUTLINE_BTN_CLASS}
              onClick={() => this.setState({ hasError: false })}
            >
              <RefreshCw className="mr-2 size-4" />
              {safeTranslate("common.retry")}
            </button>
            {this.props.onGoHome && (
              <button
                type="button"
                className={INLINE_PRIMARY_BTN_CLASS}
                onClick={() => {
                  this.setState({ hasError: false });
                  this.props.onGoHome?.();
                }}
              >
                <Home className="mr-2 size-4" />
                {safeTranslate("luchikey.errors.backHome")}
              </button>
            )}
          </div>
        </section>
      </div>
    );
  }
}
