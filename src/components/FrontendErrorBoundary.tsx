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
import i18n from "i18next";
import { LUCHIKEY_SHELL_ENABLED } from "@/config/editionCore";
import { reportFrontendError } from "@/lib/frontendLogger";
import { VIEW_STORAGE_KEY } from "@/lib/navigation";
import { isWindows } from "@/lib/platform";
import { Button } from "@/components/ui/button";
import { WindowControls } from "@/components/shell/WindowControls";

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
        bundleFeedback: i18n.t(
          "settings.advanced.logConfig.exportBundleSuccess",
          {
            path: savedPath,
            defaultValue: `已导出诊断包：${savedPath}`,
          },
        ),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setState({
        exportingBundle: false,
        bundleError: i18n.t("settings.advanced.logConfig.exportBundleFailed", {
          error: message,
          defaultValue: `导出诊断包失败：${message}`,
        }),
      });
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const isTray = this.props.surface === "tray";
    const message = LUCHIKEY_SHELL_ENABLED
      ? i18n.t("luchikey.errors.crashRecoveryHint", {
          defaultValue:
            "已尝试记录诊断信息。点击下方按钮将重置回首页并重新加载；如果问题持续，请在桌面端内提交工单反馈。",
        })
      : i18n.t("errors.frontendCrashMessage", {
          defaultValue:
            "已尝试将错误信息写入应用诊断日志。请重新加载界面；如果问题持续，请在提交 Issue 时附上日志。",
        });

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
                <WindowControls />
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
                {i18n.t("errors.frontendCrashTitle", {
                  defaultValue: "界面遇到了问题",
                })}
              </h1>
              <p className="text-sm leading-6 text-fg-2">{message}</p>
            </div>
          </div>
          <div className="space-y-2.5">
            <Button className="w-full" onClick={this.handleRecoverReload}>
              <RefreshCw className="mr-2 size-4" />
              {i18n.t("errors.reloadInterface", {
                defaultValue: "重新加载界面",
              })}
            </Button>
            {isTray ? (
              <Button
                variant="outline"
                className="w-full"
                onClick={this.handleCloseTray}
              >
                <X className="mr-2 size-4" />
                {i18n.t("common.close", { defaultValue: "关闭" })}
              </Button>
            ) : (
              <Button
                variant="outline"
                className="w-full"
                disabled={this.state.exportingBundle}
                onClick={() => void this.handleExportDiagnosticBundle()}
              >
                {this.state.exportingBundle ? (
                  <Loader2 className="mr-2 size-4 motion-safe:animate-spin" />
                ) : (
                  <Download className="mr-2 size-4" />
                )}
                {i18n.t("settings.advanced.logConfig.exportBundle", {
                  defaultValue: "导出诊断包",
                })}
              </Button>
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
                {i18n.t("errors.frontendCrashTitle", {
                  defaultValue: "界面遇到了问题",
                })}
              </h2>
              <p className="text-sm leading-6 text-fg-2">
                {i18n.t("luchikey.errors.pageCrashHint", {
                  defaultValue:
                    "当前页面遇到意外错误，侧栏和其余功能仍可正常切换使用。",
                })}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={() => this.setState({ hasError: false })}
            >
              <RefreshCw className="mr-2 size-4" />
              {i18n.t("common.retry", { defaultValue: "重试" })}
            </Button>
            {this.props.onGoHome && (
              <Button
                onClick={() => {
                  this.setState({ hasError: false });
                  this.props.onGoHome?.();
                }}
              >
                <Home className="mr-2 size-4" />
                {i18n.t("luchikey.errors.backHome", {
                  defaultValue: "回到首页",
                })}
              </Button>
            )}
          </div>
        </section>
      </div>
    );
  }
}
