import React from "react";
import { Home, RefreshCw, TriangleAlert } from "lucide-react";
import i18n from "i18next";
import { LUCHIKEY_SHELL_ENABLED } from "@/config/edition";
import { reportFrontendError } from "@/lib/frontendLogger";
import { VIEW_STORAGE_KEY } from "@/lib/navigation";
import { Button } from "@/components/ui/button";

interface FrontendErrorBoundaryState {
  hasError: boolean;
}

export class FrontendErrorBoundary extends React.Component<
  React.PropsWithChildren,
  FrontendErrorBoundaryState
> {
  state: FrontendErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): FrontendErrorBoundaryState {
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
    try {
      // 重载前清掉可能导致反复崩在同一个崩溃页的上次视图缓存
      localStorage.removeItem(VIEW_STORAGE_KEY);
    } catch {
      // 存储不可用时照常重载
    }
    window.location.reload();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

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
      <main className="relative flex min-h-screen items-center justify-center bg-[var(--lk-window,var(--bg-app))] p-6 text-fg-1">
        {/* 无边框窗口崩溃时保留顶部可拖拽区域，避免用户拖不动窗口 */}
        <div
          data-tauri-drag-region="true"
          className="fixed inset-x-0 top-0 h-11"
        />
        <section
          role="alert"
          className="w-full max-w-md space-y-5 rounded-[var(--lk-radius-card,18px)] border border-border bg-[var(--lk-page,hsl(var(--card)))] p-6 shadow-md"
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
          <Button className="w-full" onClick={this.handleRecoverReload}>
            <RefreshCw className="mr-2 size-4" />
            {i18n.t("errors.reloadInterface", {
              defaultValue: "重新加载界面",
            })}
          </Button>
        </section>
      </main>
    );
  }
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
  FrontendErrorBoundaryState
> {
  state: FrontendErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): FrontendErrorBoundaryState {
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
            <TriangleAlert className="mt-0.5 size-5 shrink-0 text-destructive" />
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
